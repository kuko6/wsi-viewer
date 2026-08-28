import { defineConfig } from 'vite'
import path from 'node:path'
import electron from 'vite-plugin-electron/simple'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  // The custom GeoTIFF worker imports GeoTIFF's dynamically loaded codecs and
  // our JPEG-2000 decoder. If Vite discovers the latter only after startup it
  // re-optimizes the dependency graph, invalidating the hashed `raw-*` module
  // URL already captured by the running worker. Pre-bundle both in the first
  // pass so development workers never retain a stale decoder URL.
  optimizeDeps: {
    include: [
      'geotiff',
      '@cornerstonejs/codec-openjpeg/decodewasmjs',
    ],
  },
  worker: {
    format: 'es',
  },
  plugins: [
    react(),
    electron({
      main: {
        entry: 'electron/main.ts',
      },
      preload: {
        input: path.join(__dirname, 'electron/preload.ts'),
      },
      // Renderer runs with nodeIntegration: false, so it must be a pure-browser
      // bundle. Do NOT enable the renderer Node polyfill — it injects
      // __require("child_process") shims that crash at runtime.
    }),
  ],
})
