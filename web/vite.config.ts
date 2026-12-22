import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import pkg from './package.json' with { type: 'json' }

const build = process.env.FOLIO_BUILD_ID || new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
const release = `v${pkg.version} · ${build}`

export default defineConfig({
  define: { 'import.meta.env.FOLIO_RELEASE': JSON.stringify(release) },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'folio-release',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ release }) })
      },
    },
    VitePWA({
      injectRegister: false,
      registerType: 'autoUpdate',
      manifest: {
        id: '/',
        name: 'Folio',
        short_name: 'Folio',
        description: 'A private Markdown workspace.',
        start_url: '/',
        display: 'standalone',
        // The opening screen has the icon's color. Once open, the page sets its own.
        theme_color: '#5a55c9',
        background_color: '#5a55c9',
        // Phones need PNG icons. They are folio.svg at each size; the maskable
        // one, like apple-touch-icon.png, fills the square for the system to cut.
        icons: [
          { src: '/folio.svg', type: 'image/svg+xml', sizes: 'any' },
          { src: '/icon-192.png', type: 'image/png', sizes: '192x192' },
          { src: '/icon-512.png', type: 'image/png', sizes: '512x512' },
          { src: '/icon-maskable-512.png', type: 'image/png', sizes: '512x512', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{html,js,mjs,css,svg,woff2,woff,ttf,wasm,webmanifest}'],
        maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
        // Do not alias / to the precached index. Open the deployed HTML on
        // navigation and use the installed shell only if the network fails.
        directoryIndex: '',
        navigateFallback: null,
        runtimeCaching: [
          {
            urlPattern: ({ sameOrigin, request, url }) =>
              sameOrigin && request.mode === 'navigate' && /^\/(?:n\/[\w-]+)?$/.test(url.pathname),
            handler: 'NetworkOnly',
            options: {
              plugins: [
                {
                  requestWillFetch: async ({ request }) =>
                    new Request(request, { signal: AbortSignal.timeout(4000) }),
                  fetchDidSucceed: async ({ response }) => {
                    if ([502, 503, 504].includes(response.status)) throw new Error('Gateway unavailable')
                    return response
                  },
                },
              ],
              precacheFallback: { fallbackURL: '/index.html' },
            },
          },
        ],
        cleanupOutdatedCaches: true,
        skipWaiting: true,
        clientsClaim: true,
      },
    }),
  ],
  worker: { format: 'es' },
  server: {
    host: '127.0.0.1',
    proxy: { '/api': { target: 'http://127.0.0.1:8080' } },
  },
})
