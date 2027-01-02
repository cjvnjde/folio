import { createReadStream, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from 'vitest/config'
import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA, type ManifestOptions } from 'vite-plugin-pwa'
import type { Plugin } from 'vite'
import pkg from './package.json' with { type: 'json' }
import { pack } from './pack.ts'

// Where scripts/dev.sh runs the API. A Git worktree has a port of its own.
const apiPort = process.env.LISTEN_ADDR?.split(':').pop() || '8080'

const build = process.env.FOLIO_BUILD_ID || new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
export const release = `v${pkg.version} · ${build}`

// Android takes the color of the bar below the installed app, and of its opening
// screen, from the manifest and not from the page. A manifest has one color, so
// each theme has its own. The page links the one it shows (see theme.ts).
const manifest = (color: string): Partial<ManifestOptions> => ({
  id: '/',
  name: 'Folio',
  short_name: 'Folio',
  description: 'A private Markdown workspace.',
  lang: 'en',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  // The same as --bg in style.css.
  theme_color: color,
  background_color: color,
  // Phones need PNG icons. They are folio.svg at each size; the maskable
  // one, like apple-touch-icon.png, fills the square for the system to cut.
  icons: [
    { src: '/folio.svg', type: 'image/svg+xml', sizes: 'any' },
    { src: '/icon-192.png', type: 'image/png', sizes: '192x192' },
    { src: '/icon-512.png', type: 'image/png', sizes: '512x512' },
    { src: '/icon-maskable-512.png', type: 'image/png', sizes: '512x512', purpose: 'maskable' },
  ],
})

// Excalidraw loads its fonts from a folder and not through imports. Without them there, it
// would ask another site. Xiaolai, for Chinese writing, is 12 MB and stays out.
const fonts = join(import.meta.dirname, 'node_modules/@excalidraw/excalidraw/dist/prod/fonts')
const fontFiles = () =>
  readdirSync(fonts, { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.woff2') && !file.startsWith('Xiaolai'),
  )
export const drawingFonts: Plugin = {
  name: 'folio-drawing-fonts',
  configureServer(server) {
    const files = new Set(fontFiles())
    server.middlewares.use('/excalidraw/fonts', (request, response, next) => {
      const file = decodeURIComponent((request.url ?? '').slice(1).split('?', 1)[0])
      if (!files.has(file)) return next()
      response.setHeader('Content-Type', 'font/woff2')
      createReadStream(join(fonts, file)).pipe(response)
    })
  },
  generateBundle() {
    for (const file of fontFiles())
      this.emitFile({
        type: 'asset',
        fileName: `excalidraw/fonts/${file}`,
        source: readFileSync(join(fonts, file)),
      })
  },
}

// The licenses of the spell check want to be where its dictionaries are, and those of the fonts
// of a PDF where the fonts are.
export const licenses: Plugin = {
  name: 'folio-licenses',
  generateBundle() {
    const modules = join(import.meta.dirname, 'node_modules')
    const dictionaries = readdirSync(modules).filter((name) => name.startsWith('dictionary-'))
    const files = dictionaries
      .map((name) => [name, 'license'])
      .concat([
        ['hunspell-wasm', 'COPYING.MPL'],
        ['@expo-google-fonts/inter', 'LICENSE_FONT'],
        ['@expo-google-fonts/jetbrains-mono', 'LICENSE_FONT'],
      ])
    for (const [name, file] of files)
      this.emitFile({
        type: 'asset',
        fileName: `licenses/${name.split('/').pop()}.txt`,
        source: readFileSync(join(modules, name, file)),
      })
  },
}

// What libraries bring along and no browser ever loads: the older formats of the fonts for
// equations, the worker that dompdf.js has as text, with a copy of its program (Folio has its own,
// src/pdf/pdfMaker.worker.ts), and the translations of Excalidraw's own interface, which stays in
// English.
export const unused: Plugin = {
  name: 'folio-unused',
  enforce: 'pre',
  transform: {
    filter: { id: /katex\.min\.css|dompdf\.esm\.js/ },
    handler: (code, id) =>
      id.includes('katex')
        ? code.replace(/,url\([^)]+\) format\("(?:woff|truetype)"\)/g, '')
        : code.replace(/^\s*var src = ".{100000,}"/m, 'var src = ""'),
  },
  generateBundle(_, bundle) {
    for (const [name, file] of Object.entries(bundle))
      if (
        file.type === 'chunk' &&
        /\/excalidraw\/dist\/prod\/locales\/(?!en-)/.test(file.facadeModuleId ?? '')
      )
        delete bundle[name]
  },
}

// The sheets of IronCalc put a handle on the page for each row that they draw, and draw the number of
// the next row right after it. For that, the browser works out the styles of the page again, dozens of
// times in each step while a sheet scrolls. Here all handles of a step come at once, when its text is
// drawn.
const sheetChanges = [
  [
    'this.canvas.parentElement?.insertBefore(r, null);',
    '(this.newHandles ??= document.createDocumentFragment()).append(r);',
  ],
  [
    'this.renderColumnHeaders(i, n.column, r.column, l), e.fillStyle = this.theme.headerCornerBackground',
    'e.fillStyle = this.theme.headerCornerBackground',
  ],
  [
    'this.renderRowHeaders(a, n, r, f), ',
    'this.renderRowHeaders(a, n, r, f), this.renderColumnHeaders(i, n.column, r.column, l), this.newHandles && this.canvas.parentElement?.append(this.newHandles), ',
  ],
]
export const quickSheets: Plugin = {
  name: 'folio-quick-sheets',
  transform: {
    filter: { id: /@ironcalc\/workbook\/dist\/ironcalc\.js/ },
    handler: (code) =>
      sheetChanges.reduce((changed, [from, to]) => {
        // An update of the library must not bring the slow way back without a word.
        if (changed.split(from).length !== 2)
          throw new Error(`IronCalc has changed. See sheetChanges in vite.config.ts: ${from}`)
        return changed.replace(from, () => to)
      }, code),
  },
}

// Each component remembers what it made, and makes again only what has changed.
export const compiledReact = [react(), babel({ presets: [reactCompilerPreset()] })]

export default defineConfig(({ mode }) => ({
  define: {
    'import.meta.env.FOLIO_RELEASE': JSON.stringify(release),
    // The demo on the website has a configuration of its own, vite.demo.ts.
    'import.meta.env.FOLIO_DEMO': 'false',
  },
  // Tests need only JSX transform; skip React Compiler, Tailwind, PWA and asset plugins.
  plugins:
    mode === 'test'
      ? [react()]
      : [
          ...compiledReact,
          tailwindcss(),
          drawingFonts,
          licenses,
          unused,
          quickSheets,
          {
            name: 'folio-release',
            generateBundle() {
              this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ release }) })
              this.emitFile({
                type: 'asset',
                fileName: 'manifest-dark.webmanifest',
                source: JSON.stringify(manifest('#050505')),
              })
            },
          },
          VitePWA({
            injectRegister: false,
            registerType: 'autoUpdate',
            manifest: manifest('#ffffff'),
            workbox: {
              importScripts: ['notifications.js'],
              globPatterns: ['**/*.{html,js,mjs,css,svg,ttf,woff2,wasm,webmanifest}'],
              // Excalidraw cuts fonts for the SVG files that it exports. Folio's pictures of a
              // canvas use the fonts of the page.
              globIgnores: ['**/chunk-TLUEWKHD-*.js', '**/subset-{shared,worker}.chunk-*.js'],
              maximumFileSizeToCacheInBytes: 16 * 1024 * 1024,
              // Do not alias / to the precached index. Open the deployed HTML on
              // navigation and use the installed shell only if the network fails.
              directoryIndex: '',
              navigateFallback: null,
              runtimeCaching: [
                // The chosen languages, so that the spell check works offline. Vite names these files
                // after their content. There are two for each language.
                {
                  urlPattern: ({ sameOrigin, url }) =>
                    sameOrigin && /^\/assets\/.+\.(?:aff|dic)$/.test(url.pathname),
                  handler: 'CacheFirst',
                  options: { cacheName: 'dictionaries', expiration: { maxEntries: 4 } },
                },
                {
                  urlPattern: ({ sameOrigin, request, url }) =>
                    sameOrigin &&
                    request.mode === 'navigate' &&
                    /^\/(?:(?:n|chat)\/[\w-]+)?$/.test(url.pathname),
                  handler: 'NetworkOnly',
                  options: {
                    plugins: [
                      {
                        requestWillFetch: async ({ request }) =>
                          new Request(request, { signal: AbortSignal.timeout(4000) }),
                        fetchDidSucceed: async ({ response }) => {
                          if ([502, 503, 504].includes(response.status))
                            throw new Error('Gateway unavailable')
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
          pack(),
        ],
  worker: { format: 'es' },
  // Long enough for a busy machine: the limit is for tests that hang, not for slow ones.
  test: {
    pool: 'threads',
    testTimeout: 30_000,
    // MathLive has nothing for Node. The tests get what a browser does.
    alias: [
      { find: /^mathlive$/, replacement: join(import.meta.dirname, 'node_modules/mathlive/mathlive.mjs') },
    ],
    setupFiles: ['src/testWaiting.ts', 'src/editor/testing/testParser.ts'],
    // A test about distances reads the style sheet. All others get an empty one.
    css: { include: /\.css\?raw$/ },
    // Node has a localStorage too, which only warns that it is not set up.
    execArgv: ['--no-experimental-webstorage'],
  },
  // Not demo.html, whose notes only exist in vite.demo.ts. With it, Vite finds no library ahead
  // and loads the page again for each one that it meets later.
  // The development server puts libraries together without the plugins above.
  optimizeDeps: { entries: ['index.html'], rolldownOptions: { plugins: [quickSheets] } },
  server: {
    host: '127.0.0.1',
    proxy: { '/api': { target: `http://127.0.0.1:${apiPort}` } },
  },
}))
