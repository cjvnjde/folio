#!/usr/bin/env node
// Inlines Folio's real stylesheets into a standalone HTML prototype.
// Always includes web/src/style.css, plus any extra CSS files passed after the HTML path
// (resolved relative to the repo root or web/src/).
//
//   ./scripts/prototype-styles.mjs <prototype.html> [editor/editor.css ...]
//   ./scripts/prototype-styles.mjs --stdout [editor/editor.css ...]
//
// Place <!-- FOLIO_CSS --> in <head> or /* FOLIO_CSS */ inside a <style> tag.
// Re-running updates the injected block in place.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '..')
const webSrc = join(repo, 'web/src')

const usage = `Usage:
  ./scripts/prototype-styles.mjs <prototype.html> [extra.css ...]
  ./scripts/prototype-styles.mjs --stdout [extra.css ...]
`

const args = process.argv.slice(2)
if (args.length === 0 || args[0] === '-h' || args[0] === '--help') {
  process.stdout.write(usage)
  process.exit(args.length === 0 ? 1 : 0)
}

const [first, ...extras] = args
const toStdout = first === '--stdout'

function resolveCss(arg) {
  for (const candidate of [resolve(repo, arg), resolve(webSrc, arg)]) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(`CSS file not found: ${arg} (checked repo root and web/src/)`)
}

function adapt(css) {
  return css
    .replace(/^@import\s+['"]tailwindcss\/[^'"]+['"][^;]*;\s*\n?/gm, '')
    .replace(/:root,\s*\.paper\s*\{/g, ":root,\n.paper,\n[data-theme='light'] {")
    .replace(/:root\[data-theme=(['"])dark\1\]/g, "[data-theme='dark']")
    .replace(/<\/style/gi, '<\\/style')
}

const files = [...new Set([join(webSrc, 'style.css'), ...extras.map(resolveCss)])]
const combined = [
  ...files.map((file) => `/* ${relative(repo, file)} */\n${adapt(readFileSync(file, 'utf8')).trim()}`),
  `/* Prototype overrides: allow scrolling and scoped light/dark previews. */
body {
  overflow: auto;
}
[data-theme='light'],
[data-theme='dark'] {
  background: var(--bg);
  color: var(--fg);
}`,
].join('\n\n')

if (toStdout) {
  process.stdout.write(combined + '\n')
  process.exit(0)
}

const target = resolve(first)
const html = readFileSync(target, 'utf8')
const htmlBlock = `<!-- FOLIO_CSS:start -->\n<style>\n${combined}\n</style>\n<!-- FOLIO_CSS:end -->`
const cssBlock = `/* FOLIO_CSS:start */\n${combined}\n/* FOLIO_CSS:end */`

const replacements = [
  [/<!-- FOLIO_CSS:start -->[\s\S]*?<!-- FOLIO_CSS:end -->/, htmlBlock],
  [/<!--\s*FOLIO_CSS\s*-->/, htmlBlock],
  [/\/\* FOLIO_CSS:start \*\/[\s\S]*?\/\* FOLIO_CSS:end \*\//, cssBlock],
  [/\/\*\s*FOLIO_CSS\s*\*\//, cssBlock],
]

const match = replacements.find(([pattern]) => pattern.test(html))
if (!match) {
  throw new Error(`No <!-- FOLIO_CSS --> or /* FOLIO_CSS */ placeholder found in ${target}`)
}

writeFileSync(
  target,
  html.replace(match[0], () => match[1]),
  'utf8',
)
console.log(`Injected ${files.map((file) => relative(webSrc, file)).join(', ')} into ${target}`)
