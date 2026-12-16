import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig(({ mode }) => {
  const micro = mode === 'micro'
  const target = 'http://127.0.0.1:' + (process.env.KOKORO_PORT || '7863')
  return {
    plugins: [react(), ...(micro ? [viteSingleFile()] : [])],
    publicDir: micro ? false : 'public',
    server: { host: '127.0.0.1', proxy: { '/api': target, '/mcp': { target, changeOrigin: true } } },
    build: {
      outDir: micro ? 'dist-micro' : 'dist',
      rollupOptions: { input: path.resolve(import.meta.dirname, micro ? 'micro.html' : 'index.html') },
    },
  }
})
