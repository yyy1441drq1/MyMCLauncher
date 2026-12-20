// Dual-runtime IPC bridge:
// - Under Electron: preload.js already populated window.launcher (no-op).
// - Under Tauri v2: wires window.launcher to Tauri core.invoke + event.listen,
//   and enables frameless titlebar drag/double-click maximize on .app-header.

interface TauriGlobal {
  core: {
    invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>
  }
  event: {
    listen<T = unknown>(event: string, handler: (event: { payload: T }) => void): Promise<() => void>
  }
  window?: {
    getCurrentWindow(): {
      startDragging(): Promise<void>
      toggleMaximize(): Promise<void>
    }
  }
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal
  }
}

export function installTauriBridge() {
  if (typeof window === 'undefined' || window.launcher) return
  const tauri = window.__TAURI__
  if (!tauri?.core?.invoke) return

  document.documentElement.dataset.runtime = 'tauri'

  const call = async (action: string, payload?: unknown) => {
    try {
      return await tauri.core.invoke('launcher_call', {
        action,
        payload: payload === undefined ? null : payload,
      })
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error))
    }
  }

  window.launcher = {
    call: call as Window['launcher']['call'],
    importDroppedSkins: async () => {
      throw new Error('拖拽导入皮肤将在 M4 迁移中接入原生文件拖放')
    },
    inspectDroppedPacks: async () => {
      throw new Error('拖拽导入整合包将在 M3 迁移中接入原生文件拖放')
    },
    onState(callback) {
      void tauri.event.listen<Parameters<typeof callback>[0]>('launcher:state', (event) => {
        callback(event.payload)
      })
    },
    onJobProgress(callback) {
      void tauri.event.listen<Parameters<typeof callback>[0]>('launcher:job-progress', (event) => {
        callback(event.payload)
      })
    },
    onNotice(callback) {
      void tauri.event.listen<Parameters<typeof callback>[0]>('launcher:notice', (event) => {
        callback(event.payload)
      })
    },
  }

  const isInteractiveTarget = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return true
    return Boolean(
      target.closest(
        'button, a, input, select, textarea, label, [role="button"], .window-controls, #header-downloads, #header-actions, .header-nav-slot, #header-update, [popover]',
      ),
    )
  }

  // 8-direction edge/corner resize hit-testing for our pure borderless WS_POPUP window
  const RESIZE_EDGE_PX = 7
  const isWindowMaximized = () =>
    Boolean(document.getElementById('window-controls')?.hasAttribute('data-maximized'))
  const detectResizeEdge = (x: number, y: number): { dir: string; cursor: string } | null => {
    if (isWindowMaximized()) return null
    const w = window.innerWidth
    const h = window.innerHeight
    const onL = x <= RESIZE_EDGE_PX
    const onR = x >= w - RESIZE_EDGE_PX
    const onT = y <= RESIZE_EDGE_PX
    const onB = y >= h - RESIZE_EDGE_PX
    if (onT && onL) return { dir: 'nw', cursor: 'nwse-resize' }
    if (onT && onR) return { dir: 'ne', cursor: 'nesw-resize' }
    if (onB && onL) return { dir: 'sw', cursor: 'nesw-resize' }
    if (onB && onR) return { dir: 'se', cursor: 'nwse-resize' }
    if (onL) return { dir: 'w', cursor: 'ew-resize' }
    if (onR) return { dir: 'e', cursor: 'ew-resize' }
    if (onT) return { dir: 'n', cursor: 'ns-resize' }
    if (onB) return { dir: 's', cursor: 'ns-resize' }
    return null
  }

  let activeResizeCursor = ''
  const setResizeCursor = (cursor: string) => {
    if (activeResizeCursor === cursor) return
    activeResizeCursor = cursor
    document.documentElement.style.cursor = cursor
  }

  document.addEventListener(
    'mousemove',
    (event) => {
      if (event.buttons !== 0) return
      const hit = detectResizeEdge(event.clientX, event.clientY)
      setResizeCursor(hit ? hit.cursor : '')
    },
    { passive: true },
  )

  document.addEventListener('mouseleave', () => {
    setResizeCursor('')
  })

  // Capture phase so 6px window-edge resizing works everywhere (even over modals or wallpaper rail)
  document.addEventListener(
    'mousedown',
    (event) => {
      if (event.button !== 0 || event.detail > 1) return
      const hit = detectResizeEdge(event.clientX, event.clientY)
      if (hit) {
        event.preventDefault()
        event.stopPropagation()
        void tauri.core.invoke('launcher_call', {
          action: 'windowStartResize',
          payload: { direction: hit.dir },
        }).catch(() => {})
        return
      }
      const target = event.target instanceof Element ? event.target : null
      if (!target?.closest('.app-header') || isInteractiveTarget(target)) return
      event.preventDefault()
      void tauri.core.invoke('launcher_call', {
        action: 'windowStartDrag',
        payload: null,
      }).catch(() => {
        void tauri.window?.getCurrentWindow().startDragging()
      })
    },
    true,
  )

  document.addEventListener('dblclick', (event) => {
    if (detectResizeEdge(event.clientX, event.clientY)) return
    const target = event.target instanceof Element ? event.target : null
    if (!target?.closest('.app-header') || isInteractiveTarget(target)) return
    void tauri.window?.getCurrentWindow().toggleMaximize()
  })

  // Reveal the native Tauri window only after the splash & CSS have painted cleanly
  const revealWindow = () => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        void tauri.core.invoke('launcher_call', { action: 'windowReady', payload: null }).catch(() => {})
      })
    })
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', revealWindow, { once: true })
  } else {
    revealWindow()
  }
}

installTauriBridge()
