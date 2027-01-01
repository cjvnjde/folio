// Builds the demo of the website: the app with sample notes and no server, as plain files
// for GitHub Pages. See contributing/user-docs.md.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'
import { files, history, notes, recent, words } from '../scripts/screenshots/vault.mjs'
import { compiledReact, drawingFonts, licenses, quickSheets, release, unused } from './vite.config.ts'

const base = '/folio/demo/'
const repo = join(import.meta.dirname, '..')

// The notes of the pictures in the docs. Their files are loaded when a note shows them.
const sampleVault: Plugin = {
  name: 'folio-sample-vault',
  resolveId: (id) => (id === 'virtual:sample-vault' ? '\0' + id : undefined),
  load(id) {
    if (id !== '\0virtual:sample-vault') return
    const imports: string[] = []
    const list = Object.entries(files).map(([path, file]) => {
      if (!('from' in file)) return JSON.stringify({ path, text: file.text })
      const content = readFileSync(file.from)
      const hash = createHash('sha256').update(content).digest('hex')
      const url = `file${imports.length}`
      imports.push(`import ${url} from ${JSON.stringify(file.from + '?url&no-inline')}`)
      return `{ path: ${JSON.stringify(path)}, url: ${url}, hash: '${hash}', size: ${content.length} }`
    })
    return `${imports.join('\n')}
      export const files = [${list.join(', ')}]
      export const notes = ${JSON.stringify(notes)}
      export const recent = ${JSON.stringify(recent)}
      export const words = ${JSON.stringify(words)}
      export const history = ${JSON.stringify(history)}`
  },
}

// demo.html is the front page here, and index.html is the one of the real app.
const frontPage: Plugin = {
  name: 'folio-demo-page',
  enforce: 'post',
  configureServer(server) {
    server.middlewares.use((request, _, next) => {
      if (request.url?.split('?', 1)[0] === base) request.url = base + 'demo.html'
      next()
    })
  },
  generateBundle(_, bundle) {
    bundle['demo.html'].fileName = 'index.html'
  },
}

export default defineConfig({
  base,
  define: {
    'import.meta.env.FOLIO_DEMO': 'true',
    'import.meta.env.FOLIO_RELEASE': JSON.stringify(release),
  },
  plugins: [
    ...compiledReact,
    tailwindcss(),
    drawingFonts,
    licenses,
    unused,
    quickSheets,
    sampleVault,
    frontPage,
  ],
  worker: { format: 'es' },
  build: {
    // Astro copies what is there to the website.
    outDir: join(repo, 'site/public/demo'),
    emptyOutDir: true,
    rolldownOptions: { input: join(import.meta.dirname, 'demo.html') },
  },
  optimizeDeps: { rolldownOptions: { plugins: [quickSheets] } },
  server: { host: '127.0.0.1', fs: { allow: [repo] } },
})
