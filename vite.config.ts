import { defineConfig } from 'vite'
import path from 'node:path'
import electron from 'vite-plugin-electron/simple'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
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
