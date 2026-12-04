const { randomUUID } = require('node:crypto')
const { withDownloadLimit } = require('./files')

const isActiveJob = ({ status }) => ['queued', 'running', 'paused', 'pausing', 'cancelling'].includes(status)
class JobInterrupted extends Error {
  constructor(status) {
    super(status === 'paused' ? '已暂停' : '已取消')
    this.status = status
  }
}
const isJobPause = (error) => error instanceof JobInterrupted && error.status === 'paused'

class Jobs {
  items = []
  current = null
  onChange = () => {}
  onProgress = () => this.onChange()
  paused = false

  constructor(downloadLimit = () => 32) {
    this.downloadLimit = downloadLimit
  }

  snapshot() {
    return this.items.map(({ view }) => ({ ...view, ...(view.steps && { steps: view.steps.map((step) => ({ ...step })) }) }))
  }

  add(name, run, key, pack, dispose, descriptor, options, review) {
    const existing = key && this.items.find((item) => item.key === key && isActiveJob(item.view))
    if (existing) return existing.view.id
    const view = { id: randomUUID(), name, status: 'queued', detail: '', progress: 0, speed: 0, ...(pack && { pack }) }
    this.items.unshift({ view, run, key, dispose, descriptor, options, review })
    this.trim()
    this.onChange()
    void this.pump()
    return view.id
  }

  trim() {
    this.items = this.items.filter((item, index) => index < 40 || isActiveJob(item.view))
  }

  journal() {
    return { paused: this.paused, items: this.items.filter((item) => item.descriptor).map((item) => ({
      descriptor: item.descriptor, key: item.key, options: item.options, review: item.review,
      view: isActiveJob(item.view) ? {
        id: item.view.id, name: item.view.name, status: item.view.status, priority: item.view.priority,
        userPaused: item.view.userPaused, pack: item.view.pack, packOptions: item.view.packOptions, packReview: item.view.packReview,
        transfer: item.view.transfer, progress: item.view.progress,
      } : item.view,
    })) }
  }

  restore(journal, resolve) {
    this.paused = journal?.paused === true
    this.items = (journal?.items || []).map((item) => {
      const { view } = item
      const resolved = resolve(item.descriptor)
      if (!resolved) return null
      if (isActiveJob(view)) {
        const paused = view.userPaused || view.packOptions || view.packReview || (view.status === 'pausing' && !this.paused)
        view.status = view.status === 'cancelling' ? 'cancelled' : paused ? 'paused' : 'queued'
        view.userPaused = view.status === 'paused'
        view.detail = view.packReview ? '等待确认更新变更' : view.packOptions ? '等待选择可选文件' : view.status === 'paused' ? '已暂停'
          : view.status === 'cancelled' ? '已取消' : ''
        view.speed = 0
        if (view.status !== 'paused' || !Number.isFinite(view.progress)) view.progress = 0
      }
      return { ...item, ...resolved }
    }).filter(Boolean)
    this.trim()
  }

  async pump() {
    if (this.paused || this.current) return
    const item = this.items.find(({ view }) => view.status === 'queued' && view.priority) ||
      this.items.findLast(({ view }) => view.status === 'queued')
    if (!item) return
    const { view } = item
    this.current = item
    view.status = 'running'
    view.priority = false
    item.transfers = new Set()
    const publish = (target) => {
      if (view.steps) {
        const known = view.steps.filter((step) => step.remaining != null)
        view.remaining = known.length ? known.reduce((sum, step) => sum + step.remaining, 0) : null
        view.speed = this.paused || item.stop ? 0 : view.steps.reduce((sum, step) => sum + step.speed, 0)
        const work = view.steps.reduce((sum, step) => sum +
          (step.status === 'done' ? 1 : step.countProgress ? (step.progress || 0) / 100 : 0), 0)
        view.progress = Math.round(100 * work / view.steps.length)
        view.detail = view.steps.find((step) => step.status === 'running')?.detail || '正在安装整合包'
        view.transfer = view.steps.find((step) => step.transfer &&
          ['running', 'paused', 'failed', 'cancelled'].includes(step.status))?.transfer || null
      }
      if (target) this.onProgress(view, target === view ? -1 : view.steps.indexOf(target))
      else this.onChange()
    }
    const checkpoint = async () => {
      while (this.paused && !item.stop) {
        view.status = 'paused'
        view.speed = 0
        this.onChange()
        item.waiting ||= new Promise((resolve) => { item.wake = resolve })
        await item.waiting
      }
      if (item.stop) throw item.stop
      if (view.status === 'paused') view.status = 'running'
    }
    const fail = (error) => {
      if (item.stop) return
      item.stop = error
      for (const controller of item.transfers) controller.abort(error)
      this.wake(item)
    }
    const reviewPackUpdate = (plan) => {
      if (item.review?.revision === plan.revision) return item.review.useNew
      view.packReview = plan
      throw new JobInterrupted('paused')
    }
    const scope = (target) => {
      let lastBytes = 0
      let lastTime = Date.now()
      let lastSample = 0
      let speedTimeout
      const update = (detail, progress = null) => {
        clearTimeout(speedTimeout)
        Object.assign(target, { detail, progress, speed: 0, transfer: null })
        if (target !== view) target.remaining = null
        lastBytes = 0
        lastTime = Date.now()
        lastSample = 0
        publish()
      }
      const meter = (bytes, total, metrics = {}) => {
        if (this.current !== item || item.stop || this.paused) return
        const { received = bytes, remaining, unit } = typeof metrics === 'number' ? {} : metrics
        const now = Date.now()
        if (now < lastSample + 220) return
        target.transfer = unit === 'items' || !Number.isFinite(bytes) || !Number.isFinite(total) ? null : { bytes, total }
        if (remaining !== undefined && target !== view) target.remaining = remaining
        target.progress = total > 0 ? Math.min(100, Math.round(bytes * 100 / total)) : null
        lastSample = now
        target.speed = Math.max(0, Math.round((received - lastBytes) * 1000 / Math.max(1, now - lastTime)))
        if (target !== view) {
          clearTimeout(speedTimeout)
          if (target.speed) speedTimeout = setTimeout(() => {
            if (this.current !== item || item.stop || this.paused) return
            target.speed = 0
            publish(target)
          }, 1600)
        }
        lastBytes = received
        lastTime = now
        publish(target)
      }
      const transfer = async (stage, work) => {
        for (;;) {
          await checkpoint()
          update(stage)
          const controller = new AbortController()
          item.transfers.add(controller)
          try {
            const result = await work(controller.signal, meter)
            if (item.stop) throw item.stop
            return result
          } catch (error) {
            if (item.stop) throw item.stop
            if (!controller.signal.aborted) throw error
          } finally {
            item.transfers.delete(controller)
          }
        }
      }
      const task = (stage, create) => transfer(stage, (signal) => create(signal, (work) =>
        work.startAndWait({ onUpdate: () => meter(work.progress, work.total,
          { unit: 'items', received: target === view ? work.progress : 0 }) })))
      const weighted = (weights) => {
        const entries = Object.entries(weights).filter(([, w]) => w > 0)
        const totalWeight = entries.reduce((sum, [, w]) => sum + w, 0) || 1
        const states = new Map(entries.map(([key, weight]) => [key, {
          weight, fraction: 0, speed: 0, active: false, stage: '', remaining: null, lastSample: 0,
        }]))
        let highWater = 0
        let activeKey = ''
        let lastPublish = 0

        const recompute = (force = false) => {
          if (this.current !== item || item.stop || this.paused) return
          const now = Date.now()
          if (!force && now < lastPublish + 220) return
          lastPublish = now

          let completed = 0
          let totalSpeed = 0
          let detail = ''
          let anyRemaining = false
          let sumRemaining = 0

          for (const [key, st] of states) {
            completed += st.weight * st.fraction
            if (st.active) {
              totalSpeed += st.speed
              if (key === activeKey && st.stage) detail = st.stage
              else if (!detail && st.stage) detail = st.stage
            }
            if (st.remaining != null) {
              anyRemaining = true
              sumRemaining += st.remaining
            }
          }

          const allDone = [...states.values()].every((st) => st.fraction >= 1)
          const rawPct = allDone ? 100 : Math.min(99, Math.round((completed * 100) / totalWeight))
          highWater = Math.max(highWater, rawPct)

          target.progress = highWater
          target.speed = this.paused || item.stop ? 0 : totalSpeed
          if (detail) target.detail = detail
          target.transfer = null
          if (target !== view) target.remaining = anyRemaining ? sumRemaining : null
          publish(force ? undefined : target)
        }

        const branch = (key) => {
          const st = states.get(key)
          if (!st) return { update, task, transfer, checkpoint, fail, reviewPackUpdate }
          let lastBytes = 0
          let lastTime = Date.now()

          const setStage = (detail, progress = null) => {
            st.active = true
            st.stage = detail
            activeKey = key
            if (progress != null && Number.isFinite(progress)) {
              st.fraction = Math.max(st.fraction, Math.min(1, progress / 100))
            }
            st.speed = 0
            lastBytes = 0
            lastTime = Date.now()
            recompute(true)
          }

          const branchMeter = (bytes, total, metrics = {}) => {
            if (this.current !== item || item.stop || this.paused) return
            const { received = bytes, remaining } = typeof metrics === 'number' ? {} : metrics
            const now = Date.now()
            if (now < st.lastSample + 180) return
            st.active = true
            activeKey = key
            if (total > 0) st.fraction = Math.max(st.fraction, Math.min(1, bytes / total))
            if (remaining !== undefined) st.remaining = remaining
            st.speed = Math.max(0, Math.round(((received - lastBytes) * 1000) / Math.max(1, now - lastTime)))
            st.lastSample = now
            lastBytes = received
            lastTime = now
            recompute(false)
          }

          const branchTransfer = async (stage, work) => {
            for (;;) {
              await checkpoint()
              setStage(stage)
              const controller = new AbortController()
              item.transfers.add(controller)
              try {
                const result = await work(controller.signal, branchMeter)
                if (item.stop) throw item.stop
                st.speed = 0
                recompute(false)
                return result
              } catch (error) {
                if (item.stop) throw item.stop
                if (!controller.signal.aborted) throw error
              } finally {
                item.transfers.delete(controller)
              }
            }
          }

          const branchTask = (stage, create) => branchTransfer(stage, (signal) => create(signal, (work) =>
            work.startAndWait({ onUpdate: () => branchMeter(work.progress, work.total,
              { unit: 'items', received: target === view ? work.progress : 0 }) })))

          return {
            update: setStage,
            task: branchTask,
            transfer: branchTransfer,
            checkpoint,
            fail,
            reviewPackUpdate,
            reuseRuntimes: undefined,
          }
        }

        const done = (key) => {
          const st = states.get(key)
          if (!st) return
          st.fraction = 1
          st.speed = 0
          st.active = false
          st.remaining = 0
          recompute(true)
        }

        return { branch, done }
      }
      return { update, task, transfer, weighted, checkpoint, fail, reviewPackUpdate, clearSpeedTimer: () => clearTimeout(speedTimeout) }
    }
    const stages = (definitions) => {
      view.steps = definitions.map(([label, remaining]) => ({
        label, detail: '', status: 'queued', progress: null, speed: 0, remaining, countProgress: remaining != null,
      }))
      publish()
      return view.steps.map((step) => async (run) => {
        await checkpoint()
        step.status = 'running'
        publish()
        const context = scope(step)
        try {
          const result = await run(context)
          Object.assign(step, { status: 'done', detail: '', progress: 100, speed: 0, remaining: 0 })
          return result
        } catch (error) {
          Object.assign(step, { status: error instanceof JobInterrupted ? error.status : 'failed', detail: describe(error), speed: 0 })
          if (error.missingFiles) step.remaining = error.missingFiles.length
          throw error
        } finally {
          context.clearSpeedTimer()
          publish()
        }
      })
    }
    try {
      const choosePackFiles = (options) => {
        if (item.options) return item.options
        view.packOptions = options
        throw new JobInterrupted('paused')
      }
      const result = await withDownloadLimit(this.downloadLimit(), () => item.run({
        ...scope(view), stages, choosePackFiles, packSelection: item.options,
      }))
      if ((view.pack || item.descriptor?.server) && typeof result === 'string') view.instanceId = result
      Object.assign(view, { status: 'done', progress: 100, speed: 0, detail: '已完成' })
    } catch (error) {
      const status = error instanceof JobInterrupted ? error.status : 'failed'
      Object.assign(view, { status, speed: 0, detail: view.packReview ? '等待确认更新变更' : view.packOptions ? '等待选择可选文件' : describe(error),
        userPaused: status === 'paused' })
      if (error.missingFiles) view.missingFiles = error.missingFiles
      if (status === 'failed') this.onError?.(view)
    } finally {
      if (view.status === 'cancelled') {
        try { await item.dispose?.() } catch (error) { this.onError?.({ ...view, detail: describe(error) }) }
      }
      this.current = null
      this.trim()
      this.onChange()
      void this.pump()
    }
  }

  pause(paused) {
    this.paused = paused
    const item = this.current
    if (item && !item.stop) {
      if (paused) {
        for (const controller of item.transfers) controller.abort(new JobInterrupted('paused'))
        item.view.status = 'paused'
        item.view.speed = 0
      } else {
        item.view.status = 'running'
        this.wake(item)
      }
    }
    this.onChange()
    if (!paused) void this.pump()
  }

  wake(item) {
    const wake = item.wake
    item.wake = null
    item.waiting = null
    wake?.()
  }

  stopCurrent(item, status) {
    item.stop = new JobInterrupted(status)
    Object.assign(item.view, { status: status === 'paused' ? 'pausing' : 'cancelling', speed: 0, priority: false })
    for (const controller of item.transfers) controller.abort(item.stop)
    this.wake(item)
    this.onChange()
  }

  pauseTask(id) {
    const item = this.items.find(({ view }) => view.id === id)
    if (!item || item.stop || item.view.userPaused) return
    if (item === this.current) return this.stopCurrent(item, 'paused')
    if (item.view.status !== 'queued') return
    Object.assign(item.view, { status: 'paused', userPaused: true, priority: false, detail: '已暂停' })
    this.onChange()
  }

  resumeTask(id) {
    const item = this.items.find(({ view }) => view.id === id && view.status === 'paused' && view.userPaused)
    if (!item || item.view.packOptions || item.view.packReview) return
    item.stop = null
    delete item.view.steps
    delete item.view.remaining
    Object.assign(item.view, { status: 'queued', userPaused: false, detail: '', progress: 0 })
    this.onChange()
    void this.pump()
  }

  selectPackFiles(id, selection) {
    const item = this.items.find(({ view }) => view.id === id && view.status === 'paused')
    if (!item?.view.packOptions || !Array.isArray(selection)) throw Error('该任务没有可选文件')
    const allowed = new Set(item.view.packOptions.map(({ id }) => id))
    if (selection.some((id) => !allowed.has(id))) throw Error('无效的整合包选项')
    item.options = [...new Set(selection)]
    delete item.view.packOptions
    this.resumeTask(id)
  }

  confirmPackUpdate(id, revision, useNew) {
    const item = this.items.find(({ view }) => view.id === id && view.status === 'paused')
    const plan = item?.view.packReview
    if (!plan || revision !== plan.revision || !Array.isArray(useNew)) throw Error('更新计划已变化，请重新查看')
    const allowed = new Set(plan.entries.filter(({ action }) => action === 'conflict').map(({ name }) => name))
    if (useNew.some((name) => !allowed.has(name))) throw Error('无效的冲突处理选项')
    item.review = { revision, useNew: [...new Set(useNew)] }
    delete item.view.packReview
    this.resumeTask(id)
  }

  prioritize(id) {
    const item = this.items.find(({ view }) => view.id === id && view.status === 'queued')
    if (!item) return
    for (const other of this.items) other.view.priority = other === item
    this.onChange()
    void this.pump()
  }

  async cancel(id) {
    const item = this.items.find(({ view }) => view.id === id && ['queued', 'running', 'paused'].includes(view.status))
    if (!item) return
    if (item === this.current) return this.stopCurrent(item, 'cancelled')
    delete item.view.packOptions
    delete item.view.packReview
    Object.assign(item.view, { status: 'cancelling', userPaused: false, priority: false })
    this.onChange()
    try {
      await item.dispose?.()
      Object.assign(item.view, { status: 'cancelled', detail: '已取消', speed: 0 })
    } catch (error) {
      Object.assign(item.view, { status: 'failed', detail: describe(error), speed: 0 })
      this.onError?.(item.view)
    }
    this.onChange()
  }

  dismiss(id) {
    const item = this.items.find(({ view }) => view.id === id && view.status === 'failed')
    if (item && !item.view.dismissed) {
      item.view.dismissed = true
      this.onChange()
    }
  }

  remove(id) {
    const index = this.items.findIndex(({ view }) => view.id === id && !isActiveJob(view))
    if (index < 0) return false
    this.items.splice(index, 1)
    this.onChange()
    return true
  }

  clearFinished() {
    const before = this.items.length
    this.items = this.items.filter(({ view }) => isActiveJob(view) || (view.status === 'failed' && !view.dismissed))
    if (this.items.length !== before) this.onChange()
    return before - this.items.length
  }

  retry(id) {
    const item = this.items.find(({ view }) => view.id === id && view.status === 'failed')
    if (!item) return
    item.view.dismissed = true
    return this.add(item.view.name, item.run, item.key, item.view.pack, item.dispose, item.descriptor, item.options, item.review)
  }
}

function describe(error) {
  if (error instanceof AggregateError && error.errors.length) {
    return error.errors.slice(0, 2).map(describe).join(' · ')
  }
  if (error?.error && typeof error.error === 'string') return error.message || error.error
  return error?.message || String(error)
}

module.exports = { Jobs, JobInterrupted, describe, isActiveJob, isJobPause }
