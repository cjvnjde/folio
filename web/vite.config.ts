import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      injectRegister: 'script',
      registerType: 'prompt',
      manifest: {
        name: 'Folio',
        short_name: 'Folio',
        start_url: '/',
        display: 'standalone',
        theme_color: '#5450bb',
        icons: [{ src: '/folio.svg', type: 'image/svg+xml', sizes: 'any' }],
      },
      workbox: {
        globPatterns: ['**/*.{html,js,mjs,css,svg,woff2,woff,ttf,wasm,webmanifest}'],
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        navigateFallback: '/index.html',
        navigateFallbackAllowlist: [/^\/$/, /^\/n\/[^/]+$/],
        cleanupOutdatedCaches: true,
        skipWaiting: false,
        clientsClaim: false,
      },
    }),
  ],
  worker: { format: 'es' },
  server: {
    host: '127.0.0.1',
    proxy: { '/api': { target: 'http://127.0.0.1:8080' } },
  },
})
