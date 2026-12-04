import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueJsx from '@vitejs/plugin-vue-jsx'
import { copyFileSync } from 'node:fs'

export default defineConfig({
  plugins: [vue(), vueJsx(), {
    name: 'skin-preview-bundle',
    closeBundle() {
      copyFileSync('node_modules/skinview3d/bundles/skinview3d.bundle.js', 'frontend-dist/skinview3d.js')
    },
  }],
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
    __VUE_OPTIONS_API__: 'false',
  },
  build: {
    outDir: 'frontend-dist',
    lib: { entry: 'frontend/main.ts', name: 'LauncherUI', formats: ['iife'], fileName: () => 'launcher-ui.js' },
  },
})
