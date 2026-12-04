import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          'world-atlas': ['world-atlas/countries-50m.json', 'topojson-client'],
        },
      },
    },
  },
  server: {
    proxy: {
      // /api/opensky/states/all  →  https://opensky-network.org/api/states/all
      '/api/opensky': {
        target: 'https://opensky-network.org',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/opensky/, '/api'),
        secure: true,
      },
    },
  },
})
