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

  document.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || event.detail > 1) return
    const target = event.target instanceof Element ? event.target : null
    if (!target?.closest('.app-header') || isInteractiveTarget(target)) return
    void tauri.window?.getCurrentWindow().startDragging()
  })

  document.addEventListener('dblclick', (event) => {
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
