import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url))

// `--mode page` builds the hosted edition: static files only, with the
// geometry engine in the browser instead of behind the API.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  base: mode === 'page' ? './' : '/',
  resolve: { alias: mode === 'page' ? [{ find: /^\.\/api$/, replacement: file('./src/api.browser.ts') }] : [] },
  build: { outDir: mode === 'page' ? 'dist-page' : 'dist', chunkSizeWarningLimit: 2000 },
  test: { testTimeout: 30_000 }, // the engine tests check hundreds of solids each
  optimizeDeps: { exclude: ['manifold-3d'] },
  server: {
    fs: { allow: [file('..')] },
    proxy: { '/api': process.env.API_URL ?? 'http://127.0.0.1:8000' },
  },
}))
