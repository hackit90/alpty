import { build, defineConfig } from 'vite'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [
    react(),
    {
      name: 'x11-sandbox',
      apply: 'serve',
      // Opaque-origin iframes cannot load Vite's development module graph.
      // Serve only this guest as a classic script. Keep CORS restricted.
      configureServer(server) {
        server.middlewares.use('/x11-guest.js', async (_, response, next) => {
          try {
            const bundle = await build({
              configFile: false,
              logLevel: 'error',
              build: {
                write: false,
                target: 'es2022',
                rollupOptions: {
                  input: resolve(server.config.root, 'src/XServerGuest.ts'),
                  output: { format: 'iife' },
                },
              },
            })
            const output = Array.isArray(bundle) ? bundle[0] : bundle
            if (!('output' in output)) throw new Error('Cannot bundle X11 guest')
            response.setHeader('Content-Type', 'application/javascript')
            response.end(output.output[0].code)
          } catch (error) {
            next(error)
          }
        })
      },
    },
  ],
  server: { port: 1435, strictPort: true },
  optimizeDeps: { esbuildOptions: { target: 'es2022' } },
  build: {
    target: 'es2022',
    outDir: '../dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/@xterm/')) return 'xterm'
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react'
        },
      },
    },
  },
})
