import { htmlLimit } from '../markdown/htmlLimit'
import { bodyStart } from '../markdown/properties'
import type { Job } from './renderer.worker'

// The longest source of each kind of block that is worth a preview.
export const limits = {
  mermaid: 24_000,
  math: 4096,
  inlineMath: 4096,
  html: 64_000,
  view: 8192,
  interactive: htmlLimit,
  srcdoc: htmlLimit,
  table: 64_000,
  embed: 8192,
  gallery: 64_000,
  note: 128_000,
}
/** How long the worker may take for one block, in milliseconds. */
export const patience = 5000

const cache = new Map<string, string>()
let cacheSize = 0
let expiry: number | undefined
let worker: Worker | undefined
let idle: number | undefined
let queue = Promise.resolve()

// Only one untrusted parser runs at a time. A stuck parser can be terminated
// without interrupting the editor, the next job or another visible preview.
function run(job: Job) {
  return new Promise<string>((resolve, reject) => {
    const active = (worker ??= new Worker(new URL('./renderer.worker.ts', import.meta.url), {
      type: 'module',
    }))
    const timer = window.setTimeout(() => stop('Preview took too long'), patience)
    function stop(message: string) {
      clearTimeout(timer)
      active.terminate()
      worker = undefined
      reject(new Error(message))
    }
    active.onerror = (event) => {
      event.preventDefault()
      stop('Could not start the preview renderer')
    }
    active.onmessage = ({ data }) => {
      clearTimeout(timer)
      if (data.error !== undefined) reject(new Error(data.error))
      else resolve(data.result)
    }
    active.postMessage(job)
  })
}

// Standalone previews can be restored before the first paint. Only embedded
// documents need a digest and fragment. Count keys against the cache budget.
function previewKey(kind: keyof typeof limits, source: string, dark: boolean) {
  if (kind === 'embed' || kind === 'table' || kind === 'math' || kind === 'inlineMath')
    return `${kind}:${source}`
  if (kind === 'mermaid') return `mermaid:${dark}:${source}`
}

function keepPreviews() {
  clearTimeout(expiry)
  expiry = window.setTimeout(() => {
    cache.clear()
    cacheSize = 0
  }, 120_000)
}

function lookup(key: string) {
  const value = cache.get(key)
  if (value !== undefined) {
    cache.delete(key)
    cache.set(key, value)
    keepPreviews()
  }
  return value
}

/** The result of an earlier call, to draw the block without waiting for the worker. */
export function compiled(kind: keyof typeof limits, source: string, dark: boolean) {
  const key = source.length <= limits[kind] && previewKey(kind, source, dark)
  return key ? lookup(key) : undefined
}

/** Turns the Markdown, a formula or a diagram into HTML, in a worker. */
export async function compile(
  kind: Job['kind'],
  source: string,
  signal: AbortSignal,
  dark: boolean,
  fragment = '',
) {
  // The last property would become a heading.
  if (kind === 'note') source = source.slice(bodyStart(source))
  if (source.length > limits[kind]) throw new Error('Source is too large to preview')
  let key = previewKey(kind, source, dark)
  if (!key) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
    key = `${kind}:${dark}:${String.fromCharCode(...new Uint8Array(digest))}:${fragment}`
  }
  signal.throwIfAborted()
  const hit = lookup(key)
  if (hit !== undefined) return hit
  const pending = queue.then(async () => {
    signal.throwIfAborted()
    const cached = lookup(key)
    if (cached !== undefined) return cached
    clearTimeout(idle)
    try {
      const output = await run({ kind, source, dark, fragment })
      cache.set(key, output)
      cacheSize += key.length + output.length
      keepPreviews()
      while (cacheSize > 2_000_000 || cache.size > 100) {
        const first = cache.keys().next().value!
        cacheSize -= first.length + cache.get(first)!.length
        cache.delete(first)
      }
      return output
    } finally {
      idle = window.setTimeout(() => {
        worker?.terminate()
        worker = undefined
      }, 120_000)
    }
  })
  // Keep subsequent previews running even if this one rejected.
  queue = pending.then(
    () => undefined,
    () => undefined,
  )
  const value = await pending
  signal.throwIfAborted()
  return value
}

// Plain edits keep the live grid. Prepare the same sanitized-on-display
// preview as a normal render for the next visit without replacing the input.
export function primeTable(source: string, signal: AbortSignal) {
  void compile('table', source, signal, false).catch(() => {})
}

// Keep the original visible until the edited copy can paint. Use the same
// object URL and compiled Markdown that the replacement widget will read.
export async function primeImage(source: string, url: string, signal: AbortSignal) {
  const image = new Image()
  image.src = url
  await Promise.all([image.decode(), source.startsWith('![') && compile('embed', source, signal, false)])
}
