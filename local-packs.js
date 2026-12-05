const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { atomicWrite, exists, filename, hashFile, inside, json, readJson } = require('./files')
const { inspectPack, importPack } = require('./content')
const { isJobPause } = require('./jobs')
const { planUpdate, selectChanges } = require('./pack-update')
const { overrideKey } = require('./pack-plan')
const { COPYFILE_FICLONE } = require('node:fs').constants
const { modFileSignatures } = require('./mod-artwork')
const { curseForgeJson } = require('./resource-api')

const archivePattern = /\.(?:mrpack|zip)$/i
const stamp = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/')
const readStamp = async (file) => stamp(await fs.stat(file))
const normalize = (value) => value.trim().normalize('NFKC').toLowerCase()

function availableName(original, existing) {
  const blocked = new Set(existing.map(normalize))
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? '' : ` (${i})`
    const result = original.slice(0, 60 - suffix.length).trimEnd() + suffix
    if (!blocked.has(normalize(result))) return result
  }
}

function compatible(target, plan, source) {
  if (target.isolation === false || target.running || !target.pack?.managed || target.pack.format !== plan.format) return false
  if (target.pack.project || source?.project) {
    return !!source?.project && target.pack.platform === source.platform && target.pack.project === source.project
  }
  return target.version === plan.spec.version && target.loader === plan.spec.loader &&
    normalize(target.pack.title || target.name) === normalize(plan.spec.name)
}

class LocalPacks {
  previews = new Map()
  reserved = new Set()
  inspecting = Promise.resolve()
  blocked = new Set()
  constructor(game, getInstances, minecraftRoots = () => []) {
    this.game = game
    this.getInstances = getInstances
    this.minecraftRoots = minecraftRoots
    this.temp = path.join(game.root, 'pack-previews')
    this.transactions = path.join(game.root, 'pack-transactions')
  }

  async resetPreviews(keep = []) {
    if (!await exists(this.temp)) return
    const saved = new Set(keep)
    for (const entry of await fs.readdir(this.temp, { withFileTypes: true })) {
      if (entry.isFile() && archivePattern.test(entry.name) && !saved.has(path.parse(entry.name).name)) {
        await fs.rm(inside(this.temp, entry.name), { force: true })
      }
    }
  }

  savedRecord(record) {
    if (typeof record.file !== 'string' || !path.isAbsolute(record.file) || !archivePattern.test(record.file)) {
      throw Error('整合包任务的文件位置无效')
    }
    return { ...record, snapshot: inside(this.temp, record.id + path.extname(record.file)) }
  }

  inspect(paths) {
    const result = this.inspecting.then(() => this.inspectBatch(paths))
    this.inspecting = result.catch(() => {})
    return result
  }

  async inspectBatch(paths) {
    if (!Array.isArray(paths)) throw Error('整合包文件列表无效')
    const results = []
    for (const file of new Set(paths)) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue
      const label = path.basename(file)
      let snapshot
      try {
        if (/\.jar$/i.test(label)) throw Error('单个 Mod 请前往「Mod 管理 → 添加 Mod」')
        if (!archivePattern.test(label)) throw Error('请选择 .mrpack 或 .zip 整合包')
        const fileStat = await fs.stat(file)
        if (!fileStat.isFile()) throw Error('请选择整合包文件')
        const sourceStamp = stamp(fileStat)
        const existing = [...this.previews.values()].find((row) =>
          row.file === file && row.stamp === sourceStamp && !row.discarded && !row.task)
        if (existing) {
          results.push(this.view(existing))
          continue
        }
        const id = randomUUID()
        snapshot = inside(this.temp, id + path.extname(file))
        const record = { id, file, label, snapshot, stamp: sourceStamp }
        await this.copy(record)
        record.plan = await inspectPack(snapshot, path.parse(label).name)
        record.hash = await hashFile(snapshot, 'sha512')
        if (record.plan.format === 'modrinth') {
          const resolved = await json(`https://api.modrinth.com/v2/version_file/${record.hash}?algorithm=sha512`,
            { timeout: 3000 }).catch(() => null)
          if (resolved?.project_id && resolved.id) {
            record.source = { platform: 'modrinth', project: resolved.project_id, releaseId: resolved.id }
          }
        } else if (record.plan.format === 'curseforge') {
          const { sha1, fingerprint } = await modFileSignatures(snapshot)
          const result = await curseForgeJson('/fingerprints/432', (value) => Array.isArray(value?.data?.exactMatches),
            AbortSignal.timeout(3000), { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ fingerprints: [fingerprint] }) }).catch(() => null)
          const match = result?.data.exactMatches.find(({ file }) => file?.fileFingerprint === fingerprint &&
            Number.isSafeInteger(file.modId) && file.modId > 0 && Number.isSafeInteger(file.id) && file.id > 0 &&
            file.hashes?.some((hash) => hash.algo === 1 && hash.value?.toLowerCase() === sha1))
          if (match) record.source = { platform: 'curseforge', project: String(match.file.modId), releaseId: String(match.file.id) }
        }
        this.previews.set(id, record)
        results.push(this.view(record))
      } catch (error) {
        if (snapshot) await fs.rm(snapshot, { force: true })
        const reason = /central directory|end of central|invalid CEN|unexpected EOF/i.test(error.message)
          ? '压缩包损坏或未完整下载' : error.message
        results.push({ label, error: reason })
      }
    }
    const names = [...this.getInstances().map((item) => item.name), ...this.reserved]
    for (const result of results) {
      if (!result.id) continue
      result.suggested = availableName(result.name, names)
      result.conflict = result.suggested !== result.name
      names.push(result.suggested)
    }
    return results
  }

  view(record) {
    const { plan, source, label, id } = record
    return {
      id, label, format: plan.format, release: plan.release, ...plan.spec, verified: !!source,
      targets: this.getInstances().filter((item) => compatible(item, plan, source)).map((item) => ({
        id: item.id, name: item.name, version: item.version, loader: item.loader, release: item.pack?.release,
      })),
    }
  }

  async copy(record) {
    if (record.stamp !== await readStamp(record.file).catch(() => '')) {
      throw Error('原压缩包已变化，请重新选择文件预览')
    }
    await fs.mkdir(this.temp, { recursive: true })
    await fs.copyFile(record.file, record.snapshot)
    if (record.stamp !== await readStamp(record.file).catch(() => '') ||
        (record.hash && record.hash !== await hashFile(record.snapshot, 'sha512'))) {
      await fs.rm(record.snapshot, { force: true })
      throw Error('原压缩包已变化，请重新选择文件预览')
    }
  }

  async discard(ids) {
    if (!Array.isArray(ids)) return
    for (const id of ids) {
      const row = this.previews.get(id)
      if (!row || row.task || row.confirming) continue
      row.discarded = true
      this.previews.delete(id)
      await fs.rm(row.snapshot, { force: true })
    }
  }

  async verify(record) {
    if (record.stamp !== await readStamp(record.file).catch(() => '')) throw Error('原压缩包已变化，请重新选择文件预览')
    if (!await exists(record.snapshot)) await this.copy(record)
  }

  async run(record, job, action, name, commit, instanceId, target, dir) {
    let suspended = false
    try {
      if (!await exists(record.snapshot)) await this.copy(record)
      if (record.hash && await hashFile(record.snapshot, 'sha512') !== record.hash) throw Error('整合包副本校验失败')
      record.plan ||= await inspectPack(record.snapshot, path.parse(record.label).name)
      if (action === 'new' && this.getInstances().some((item) => normalize(item.name) === normalize(name))) {
        throw Error('实例名称已被使用，请重新导入并更改名称')
      }
      const reuseRoots = target ? [this.game.instanceRoot(target.id)] : []
      try {
        const installedName = filename(record.plan.spec.name)
        reuseRoots.push(...this.minecraftRoots().map((root) => path.join(root, 'versions', installedName)))
      } catch {
        // A display name with filesystem punctuation cannot match an existing version folder.
      }
      return await importPack(this.game, record.snapshot, job, commit, {
        plan: record.plan, name, source: record.source, local: true, reuseRoots, instanceId,
        optionalDefaults: target?.pack?.selectedOptional, updating: Boolean(target),
        dirPath: dir?.dirPath, dirId: dir?.dirId, isolationMode: dir?.isolationMode, sharedConvention: dir?.sharedConvention,
      })
    } catch (error) {
      suspended = isJobPause(error)
      throw error
    } finally {
      if (!suspended) await this.release(record, action, name)
    }
  }

  async release(record, action, name) {
    if (action === 'new') this.reserved.delete(name)
    await fs.rm(record.snapshot, { force: true })
    // Keep completed preview IDs briefly to make repeated confirmations idempotent.
    setTimeout(() => this.previews.delete(record.id), 30 * 60 * 1000).unref()
  }

  marker(id) {
    return inside(this.transactions, id + '.json')
  }

  async recover(marker, installed) {
    const current = this.game.instanceRoot(marker.id)
    const stage = this.game.instanceRoot(marker.stage)
    const backup = this.game.instanceRoot(marker.backup)
    if (!installed && await exists(backup)) {
      if (await exists(current)) await fs.rename(current, stage)
      await fs.rename(backup, current)
    }
    if (!marker.restoring) await fs.rm(stage, { recursive: true, force: true })
    if (marker.source) await fs.rm(this.game.instanceRoot(marker.source), { recursive: true, force: true })
    if (installed && !marker.retainBackup) await fs.rm(backup, { recursive: true, force: true })
    if (installed && marker.oldBackup) {
      await fs.rm(this.game.instanceRoot(marker.oldBackup), { recursive: true, force: true })
    }
    await fs.rm(this.marker(marker.id), { force: true })
  }

  async recoverUpdates(onError = () => {}) {
    if (!await exists(this.transactions)) return
    for (const file of await fs.readdir(this.transactions)) {
      if (!file.endsWith('.json')) continue
      try {
        const marker = await readJson(inside(this.transactions, file))
        const ids = [marker.id, marker.stage, marker.backup, marker.source, marker.oldBackup].filter(Boolean)
        if (file !== marker.id + '.json' || !marker.stage || !marker.backup || !marker.updateId ||
            ids.some((id) => typeof id !== 'string') || new Set(ids).size !== ids.length) {
          throw Error('无效的整合包更新恢复记录')
        }
        const current = this.getInstances().find((item) => item.id === marker.id)
        await this.recover(marker, current?.pack?.updateId === marker.updateId)
      } catch (error) {
        this.blocked.add(file.slice(0, -5))
        onError(file, error)
      }
    }
  }

  async finishTransaction(marker, installed) {
    try {
      await this.recover(marker, installed)
    } catch (error) {
      this.blocked.add(marker.id)
      throw Error('整合包事务需要恢复，请重新打开启动器。' + error.message, { cause: error })
    }
  }

  async switchInstance(marker, target, incoming, save) {
    await fs.rename(this.game.instanceRoot(marker.id), this.game.instanceRoot(marker.backup))
    await fs.rename(this.game.instanceRoot(marker.stage), this.game.instanceRoot(marker.id))
    const revision = ({ version, versionType, loader, loaderVersion, javaMajor, profile, pack, recentPlay }) =>
      ({ version, versionType, loader, loaderVersion, javaMajor, profile, pack, recentPlay })
    await save({
      ...revision(incoming),
      recentPlay: marker.restoring ? incoming.recentPlay : target.recentPlay,
      pack: { ...incoming.pack, updateId: marker.updateId },
      packBackup: { ...revision(target), id: marker.backup, created: new Date().toISOString() },
    })
  }

  async restoreInstance(target, updateId, job, save) {
    if (target.dirPath) throw Error('导入目录中的整合包暂不支持恢复备份')
    const backup = target.packBackup
    if (!backup) throw Error('没有可恢复的整合包备份')
    const marker = { id: target.id, stage: backup.id, backup: randomUUID(), updateId, restoring: true, retainBackup: true }
    const markerPath = this.marker(target.id)
    if (await exists(markerPath)) throw Error('此实例的上次整合包更新需要恢复')
    if (!await exists(this.game.instanceRoot(backup.id))) throw Error('整合包备份目录已不存在')
    let installed = false
    await atomicWrite(markerPath, JSON.stringify(marker))
    try {
      await job.checkpoint()
      job.update('恢复旧版实例')
      await this.switchInstance(marker, target, backup, save)
      installed = true
    } finally {
      await this.finishTransaction(marker, installed)
    }
  }

  async updateInstance(target, incoming, job, save, repair = false) {
    if (target.dirPath) throw Error('导入目录中的整合包暂不支持更新')
    const current = this.game.instanceRoot(target.id)
    const source = this.game.instanceRoot(incoming.id)
    const stage = randomUUID()
    const merged = this.game.instanceRoot(stage)
    const marker = { id: target.id, stage, backup: randomUUID(), source: incoming.id,
      updateId: incoming.id, retainBackup: true, oldBackup: target.packBackup?.id }
    let installed = false
    const markerPath = this.marker(target.id)
    if (await exists(markerPath)) throw Error('上次更新需要恢复，请重新打开启动器')
    job.update('核对本地文件')
    const { actions, files } = await planUpdate(current, source, target.pack, incoming.pack, job.checkpoint, repair)
    const changes = actions.filter(({ action }) => action !== 'keep')
    const revision = createHash('sha256').update(JSON.stringify([incoming.id, incoming.profile, actions])).digest('hex')
    const plannedBytes = [...files.values()].reduce((total, file) => total + (file.size || 0), 0)
    let useNew = []
    if (job.reviewPackUpdate) {
      useNew = job.reviewPackUpdate({
        revision, plannedBytes, entries: changes.map(({ name, action, revised }) => ({ name, action, removes: revised === null })),
        before: [target.pack.release, target.version, target.loader, target.loaderVersion].filter(Boolean).join(' · '),
        after: [incoming.pack.release, incoming.version, incoming.loader, incoming.loaderVersion].filter(Boolean).join(' · '),
      })
    } else if (changes.some(({ action }) => action === 'conflict')) {
      throw Error('本地文件与新版冲突，请先选择处理方式')
    }
    const { locations, removals, copies } = selectChanges(actions, new Set(useNew))
    let bytes = 0
    for (const [key, file] of files) if (!removals.has(key)) bytes += file.size || 0
    for (const { name } of copies) bytes += (await fs.stat(inside(source, name))).size
    const disk = await fs.statfs(path.dirname(current), { bigint: true })
    if (disk.bavail * disk.bsize < BigInt(bytes)) throw Error('磁盘空间不足，无法暂存更新和保留旧版备份')
    try {
      await atomicWrite(markerPath, JSON.stringify(marker))
      job.update('准备新版实例')
      await fs.cp(current, merged, {
        recursive: true, errorOnExist: true, force: false, mode: COPYFILE_FICLONE,
        filter: async (file) => {
          await job.checkpoint()
          if ((await fs.lstat(file)).isSymbolicLink()) throw Error('实例含有链接文件，请将整合包导入为新实例')
          return !removals.has(overrideKey(path.relative(current, file).split(path.sep).join('/')))
        },
      })
      for (const { name, destination } of copies) {
        await job.checkpoint()
        const output = inside(merged, destination)
        await fs.mkdir(path.dirname(output), { recursive: true })
        await fs.copyFile(inside(source, name), output, COPYFILE_FICLONE)
      }
      await job.checkpoint()
      job.update('应用新版整合包')
      await this.switchInstance(marker, target, { ...incoming, pack: { ...incoming.pack, locations } }, save)
      installed = true
    } finally {
      if (await exists(markerPath)) await this.finishTransaction(marker, installed)
      else await fs.rm(merged, { recursive: true, force: true })
    }
  }
}

module.exports = { LocalPacks, availableName, compatible, normalize }
