/**
 * PIZZA Launcher Release Changelog Registry
 * Keep copy concise, human-readable, and scannable at a glance.
 * Latest version MUST be listed first.
 */

export type ReleaseItemKind = 'feat' | 'improve' | 'perf' | 'fix'

export interface ReleaseItem {
  kind: ReleaseItemKind
  title: string
  detail: string
}

export interface ReleaseNote {
  version: string
  date: string
  headline: string
  items: ReleaseItem[]
}

export const RELEASE_KIND_LABELS: Record<ReleaseItemKind, string> = {
  feat: '新功能',
  improve: '体验',
  perf: '性能',
  fix: '修复',
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '0.9.0',
    date: '2026-12-22',
    headline: '全新主页舞台、「今日发现」探索与站内新闻阅读',
    items: [
      {
        kind: 'feat',
        title: '全新主页舞台与「今日发现」',
        detail: '默认窗口与主页比例更紧凑精致，支持卡片内快捷切换账号，向下滚动即可展开热门整合包榜单与探索画廊。',
      },
      {
        kind: 'feat',
        title: '整合包与社区新闻站内预览',
        detail: '整合包支持完整图文介绍、画廊与版本抽屉一键安装；新闻拆分为官方动态、游戏更新与 Modrinth，点击标题即可站内阅读。',
      },
      {
        kind: 'feat',
        title: '版本更新说明弹窗',
        detail: '更新重启后自动汇总展示错过的版本变更，新功能与修复一眼看完。',
      },
      {
        kind: 'improve',
        title: '正版皮肤自动同步与界面打磨',
        detail: '登录微软正版账号后自动将当前皮肤加入「我的皮肤」；优化明暗主题键位占用图、搜索框与全站视觉细节。',
      },
    ],
  },
  {
    version: '0.8.0',
    date: '2026-12-20',
    headline: '大屏动态壁纸模式与跨实例全局键位同步',
    items: [
      {
        kind: 'feat',
        title: '大屏动态壁纸模式',
        detail: '新增全屏沉浸动态背景，支持直接同步 Wallpaper Engine 壁纸并内置多套 60fps 原创动态壁纸。',
      },
      {
        kind: 'feat',
        title: '跨实例全局键位同步',
        detail: '一次配置即可同步所有实例键位，自动识别已装 Mod 中文键名并支持游戏内改动双向回写。',
      },
      {
        kind: 'perf',
        title: '多线程极速自更新',
        detail: '更新下载支持多源分片加速与断点续传，大幅缩短更新等待时间。',
      },
    ],
  },
  {
    version: '0.7.0',
    date: '2026-12-10',
    headline: '樱花联机、Mod 中文翻译与下载体验升级',
    items: [
      {
        kind: 'feat',
        title: 'SakuraFrp 好友联机',
        detail: '首页侧栏直接一键开启樱花内网穿透或输入好友地址直连，无需繁琐配置。',
      },
      {
        kind: 'improve',
        title: 'Mod 中文译名与图标补全',
        detail: '接入 MC 百科词条与资源图标补全，已安装列表顺序更稳定、查找更直观。',
      },
      {
        kind: 'improve',
        title: '多游戏目录管理',
        detail: '支持快速挂载已有 .minecraft 目录与第三方启动器实例，统一管理不重复下载。',
      },
      {
        kind: 'fix',
        title: '下载取消与残余清理',
        detail: '优化下载速度与剩余时间显示，取消任务立即生效并自动清理临时文件。',
      },
    ],
  },
  {
    version: '0.6.0',
    date: '2026-11-28',
    headline: 'Clean Flat Pixel 视觉重塑与光影资源库',
    items: [
      {
        kind: 'feat',
        title: '全新 Clean Flat Pixel 设计语言',
        detail: '浅瓷白与曜石黑双主题搭配多款强调色，引入实时点阵动效背景与像素触感反馈。',
      },
      {
        kind: 'improve',
        title: '双源资源下载中心',
        detail: '聚合 Modrinth 与 CurseForge 资源检索，支持整合包、Mod、光影与数据包一站安装。',
      },
      {
        kind: 'improve',
        title: '皮肤与正版账号管理',
        detail: '支持多正版与离线账号快捷切换、本地皮肤库预览与一键应用。',
      },
    ],
  },
  {
    version: '0.5.0',
    date: '2026-11-12',
    headline: '原生 Rust 单文件核心',
    items: [
      {
        kind: 'perf',
        title: 'Tauri v2 原生单文件架构',
        detail: '更轻的内存占用与更快的冷启动速度，自动探测并托管匹配版本 Java 运行时。',
      },
      {
        kind: 'feat',
        title: '完整实例隔离与存档工具箱',
        detail: '支持独立版本目录隔离、整合包导入导出、崩溃日志诊断与世界备份。',
      },
    ],
  },
]

function parseSemver(v: string): [number, number, number] {
  const clean = v.trim().replace(/^v/i, '').split('-')[0] || '0.0.0'
  const parts = clean.split('.').map((n) => Number.parseInt(n, 10) || 0)
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0]
}

export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

/**
 * Returns the list of releases the user has missed since `lastSeenVersion`,
 * ordered newest-first.
 * - If `lastSeenVersion` is empty (user upgraded from a build before changelog tracking),
 *   returns only the current/latest release so they aren't flooded with old history.
 * - If `lastSeenVersion` >= `currentVersion`, returns an empty array.
 */
export function getMissedReleases(
  lastSeenVersion: string | undefined,
  currentVersion: string,
): ReleaseNote[] {
  const current = currentVersion.trim() || RELEASE_NOTES[0]?.version || '0.8.0'
  const seen = (lastSeenVersion || '').trim()

  if (!seen) {
    const exact = RELEASE_NOTES.find((r) => compareVersions(r.version, current) === 0)
    return exact ? [exact] : RELEASE_NOTES.slice(0, 1)
  }

  if (compareVersions(seen, current) >= 0) {
    return []
  }

  const missed = RELEASE_NOTES.filter(
    (r) => compareVersions(r.version, seen) > 0 && compareVersions(r.version, current) <= 0,
  )

  if (missed.length) return missed

  // Fallback if currentVersion is newer than the latest recorded entry
  return [
    {
      version: current,
      date: new Date().toISOString().slice(0, 10),
      headline: `已更新至 v${current}`,
      items: [
        {
          kind: 'improve',
          title: '新版本已就绪',
          detail: '包含近期功能更新、性能提升与问题修复。',
        },
      ],
    },
  ]
}
