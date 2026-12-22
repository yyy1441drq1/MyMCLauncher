/**
 * PIZZA Launcher Reusable Icon Pack (Single Source of Truth)
 * Consolidates all approved launcher icons for direct reuse via <PxIcon /> (Vue)
 * or pxIcon() / iconPack (TSX), avoiding ad-hoc inline SVG duplication.
 */
export const ICON_ATTRS = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '2',
  'stroke-linecap': 'square',
  'stroke-linejoin': 'miter',
  'aria-hidden': 'true',
} as const

export interface IconRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly fill?: boolean
}

export interface IconSpec {
  readonly viewBox?: string
  readonly fill?: 'none' | 'currentColor'
  readonly strokeWidth?: number
  readonly linecap?: 'square' | 'round' | 'butt'
  readonly linejoin?: 'miter' | 'round' | 'bevel'
  readonly paths?: readonly string[]
  readonly rects?: readonly IconRect[]
}

export const iconPaths = {
  // Navigation & Core Actions
  play: 'M6 4 L20 12 L6 20 Z',
  download: 'M12 4 V15 M7 11 L12 16 L17 11 M4 17 V20 H20 V17',
  back: 'M20 12 H5 M11 6 L5 12 L11 18',
  arrowRight: 'M4 12 H19 M13 6 L19 12 L13 18',
  arrowUpTop: 'M5 4 H19 M12 20 V8 M7 13 L12 8 L17 13',
  chevronRight: 'M9 5 L16 12 L9 19',
  chevronDown: 'M5 9 L12 16 L19 9',
  chevronUp: 'M5 15 L12 8 L19 15',
  externalLink: 'M14 4 H20 V10 M10 14 L20 4 M18 13 V20 H4 V6 H11',
  refresh: 'M4 10 V5 H9 M20 14 V19 H15 M5 5 H17 V9 M19 19 H7 V15',
  plus: 'M12 5 V19 M5 12 H19',
  close: 'M5 5 L19 19 M19 5 L5 19',
  pause: 'M8 5 V19 M16 5 V19',
  resume: 'M7 5 L19 12 L7 19 Z',
  warning: 'M4 4 H20 V20 H4 Z M12 8 V13 M12 16.5 V17',
  trash: 'M4 6 H20 M9 6 V3 H15 V6 M6 6 V20 H18 V6 M10 10 V16 M14 10 V16',
  folder: 'M3 6 H10 L12 8 H21 V19 H3 Z',
  folderPlus: 'M3 6 H10 L12 8 H21 V19 H3 Z M12 11 V16 M9.5 13.5 H14.5',
  search: 'M4 4 H15 V15 H4 Z M15 15 L20 20',
  more: 'M5 11 H7 V13 H5 Z M11 11 H13 V13 H11 Z M17 11 H19 V13 H17 Z',
  skin: 'M7 4 H17 L20 8 L17 10 V20 H7 V10 L4 8 Z',

  // Resource Types & Metrics
  version: 'M12 3 L20 7.5 V16.5 L12 21 L4 16.5 V7.5 Z M4 7.5 L12 12 L20 7.5 M12 12 V21',
  modpack: 'M4 8 L7 4 H17 L20 8 V20 H4 Z M4 8 H20 M12 4 V8 M10 13 H14',
  mod: 'M4 10 H14 V20 H4 Z M10 10 V4 H20 V14 H14',
  datapack: 'M7 7 H17 V17 H7 Z M10 4 V7 M14 4 V7 M10 17 V20 M14 17 V20 M4 10 H7 M4 14 H7 M17 10 H20 M17 14 H20',
  resourcepack: 'M4 4 H20 V20 H4 Z M4 16 H9 V13 H14 V15 H20',
  shader: 'M9 9 H15 V15 H9 Z M12 3 V6 M12 18 V21 M3 12 H6 M18 12 H21',
  downloads: 'M12 4 V15 M7 11 L12 16 L17 11 M4 17 V20 H20 V17',
  updated: 'M4 4 H20 V20 H4 Z M12 8 V12 H16',
  source: 'M4 4 H20 V20 H4 Z M4 12 H20 M12 4 V20',
  heart: 'M12 20 L4 12 V7 H8 L12 10 L16 7 H20 V12 Z',
  server: 'M4 4 H20 V11 H4 Z M4 13 H20 V20 H4 Z M15 7.5 H17 M15 16.5 H17',
  news: 'M4 5 H20 V19 H4 Z M8 9 H16 M8 13 H16 M8 16 H12',
  puzzle: 'M4 4 H10 V7 H14 V4 H20 V10 H17 V14 H20 V20 H14 V17 H10 V20 H4 V14 H7 V10 H4 Z',

  // Toolbox Icons
  crash: 'M13.5 3 5.5 13.5h6l-1 7.5 8-10.5h-6l1-7.5Z',
  clean: 'M12.5 4.9a1.6 1.6 0 0 1 2.2 0l2.6 2.6a1.6 1.6 0 0 1 0 2.2l-5.8 5.8a1.6 1.6 0 0 1-2.2 0l-2.6-2.6a1.6 1.6 0 0 1 0-2.2Z M8.7 8.7 13.5 13.5 M4.5 20.2 H19.5',
  backup: 'M4 4 H20 V20 H4 Z M10 4 V12 H14 V4 M8 16 H16',
  log: 'M4 4 H20 V20 H4 Z M8 9 L11 12 L8 15 M13 15 H16',
  brandCube: 'M3 3 H9 V9 H3 Z M15 3 H21 V9 H15 Z M9 9 H15 V15 H9 Z M3 15 H9 V21 H3 Z M15 15 H21 V21 H15 Z',
} as const

export const iconPack = {
  // Navigation & Core Actions
  play: { paths: [iconPaths.play] },
  download: { paths: [iconPaths.download] },
  back: { paths: [iconPaths.back] },
  arrowRight: { paths: [iconPaths.arrowRight] },
  arrowUpTop: { paths: [iconPaths.arrowUpTop] },
  chevronLeft: {
    viewBox: '0 0 16 16',
    fill: 'currentColor',
    rects: [
      { x: 9, y: 3, width: 2, height: 2 },
      { x: 7, y: 5, width: 2, height: 2 },
      { x: 5, y: 7, width: 2, height: 2 },
      { x: 7, y: 9, width: 2, height: 2 },
      { x: 9, y: 11, width: 2, height: 2 },
    ],
  },
  chevronRight: {
    viewBox: '0 0 16 16',
    fill: 'currentColor',
    rects: [
      { x: 5, y: 3, width: 2, height: 2 },
      { x: 7, y: 5, width: 2, height: 2 },
      { x: 9, y: 7, width: 2, height: 2 },
      { x: 7, y: 9, width: 2, height: 2 },
      { x: 5, y: 11, width: 2, height: 2 },
    ],
  },
  chevronDown: { paths: [iconPaths.chevronDown] },
  chevronUp: { paths: [iconPaths.chevronUp] },
  externalLink: { paths: [iconPaths.externalLink] },
  refresh: { paths: [iconPaths.refresh] },
  plus: { paths: [iconPaths.plus] },
  close: { paths: [iconPaths.close] },
  pause: { paths: [iconPaths.pause] },
  resume: { paths: [iconPaths.resume] },
  warning: { paths: [iconPaths.warning] },
  trash: { paths: [iconPaths.trash] },
  folder: { paths: [iconPaths.folder] },
  folderPlus: { paths: [iconPaths.folderPlus] },
  search: { paths: [iconPaths.search] },
  more: {
    fill: 'currentColor',
    rects: [
      { x: 4, y: 10.5, width: 3, height: 3 },
      { x: 10.5, y: 10.5, width: 3, height: 3 },
      { x: 17, y: 10.5, width: 3, height: 3 },
    ],
  },
  skin: {
    paths: [iconPaths.skin],
    linecap: 'round',
    linejoin: 'round',
  },

  // Resource Types & Metrics
  version: { paths: [iconPaths.version] },
  downloads: { paths: [iconPaths.downloads] },
  updated: { paths: [iconPaths.updated] },
  source: { paths: [iconPaths.source] },
  heart: { paths: [iconPaths.heart] },
  server: { paths: [iconPaths.server] },
  news: { paths: [iconPaths.news] },
  puzzle: { paths: [iconPaths.puzzle] },
  mod: { paths: [iconPaths.mod] },
  modpack: { paths: [iconPaths.modpack] },
  datapack: {
    paths: [iconPaths.datapack],
    rects: [{ x: 10, y: 10, width: 4, height: 4, fill: true }],
  },
  resourcepack: {
    paths: [iconPaths.resourcepack],
    rects: [{ x: 7, y: 7, width: 3, height: 3, fill: true }],
  },
  shader: {
    paths: [iconPaths.shader],
    rects: [
      { x: 5, y: 5, width: 2, height: 2, fill: true },
      { x: 17, y: 5, width: 2, height: 2, fill: true },
      { x: 5, y: 17, width: 2, height: 2, fill: true },
      { x: 17, y: 17, width: 2, height: 2, fill: true },
    ],
  },

  // Toolbox Icons
  crash: {
    paths: [iconPaths.crash],
    strokeWidth: 1.9,
    linecap: 'round',
    linejoin: 'round',
  },
  clean: {
    paths: [iconPaths.clean],
    strokeWidth: 1.9,
    linecap: 'round',
    linejoin: 'round',
  },
  backup: { paths: [iconPaths.backup] },
  log: { paths: [iconPaths.log] },
  brandCube: { paths: [iconPaths.brandCube] },
} as const satisfies Record<string, IconSpec>

export type IconName = keyof typeof iconPack

/**
 * PIZZA Brand Mark — matches desktop launcher.ico (9×9 seamless borderless pixel pizza slice, 无分割线 B)
 * 4 crisp vector layers: obsidian core, contiguous white edge, contiguous silver crust, and --accent pepperoni
 */
export const brandLogo = {
  viewBox: '0 0 9 9',
  backing:
    'M2 0h3v1.04h-3zM2 1h4v1.04h-4zM2 2h5v1.04h-5zM1 3h7v1.04h-7zM1 4h8v1.04h-8zM1 5h8v1.04h-8zM0 6h9v1.04h-9zM0 7h6v1.04h-6zM0 8h3v1h-3z',
  outline:
    'M2 2h1v1h-1zM1 3h1v1.04h-1zM1 4h1v1.04h-1zM1 5h1v1h-1zM0 6h1v1.04h-1zM6 6h1v1h-1zM0 7h1v1.04h-1zM3 7h3v1h-3zM0 8h3v1h-3z',
  crust:
    'M2 0h3v1.04h-3zM3 1h3v1.04h-3zM5 2h2v1.04h-2zM6 3h2v1.04h-2zM7 4h2v1.04h-2zM7 5h2v1.04h-2zM8 6h1v1h-1z',
  pepperoni: 'M3 3h1v1h-1zM3 5h1v1h-1zM5 5h1v1h-1z',
} as const
