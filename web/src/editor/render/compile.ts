import { htmlLimit } from '../../markdown/htmlLimit'
import { bodyStart } from '../../markdown/properties'
import type { Sides } from '../diagrams/sides'
import type { FlowJob, FlowResult, Job, PrintJob, SequenceJob, SequenceResult } from './renderer.worker'
import type { Change } from '../diagrams/sequence'

// The longest source of each kind of block that is worth a preview.
export const limits = {
  mermaid: 24_000,
  math: 4096,
  inlineMath: 4096,
  html: 64_000,
  inlineHtml: 64_000,
  view: 8192,
  chart: 8192,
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
function run<Result>(job: Job | FlowJob | SequenceJob | PrintJob, time = patience) {
  return new Promise<Result>((resolve, reject) => {
    const active = (worker ??= new Worker(new URL('./renderer.worker.ts', import.meta.url), {
      type: 'module',
    }))
    const timer = window.setTimeout(() => stop('Preview took too long'), time)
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

// Runs a job after all others.
async function enqueue<Result>(signal: AbortSignal, job: () => Promise<Result>) {
  const pending = queue.then(async () => {
    signal.throwIfAborted()
    clearTimeout(idle)
    try {
      return await job()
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
  const result = await pending
  signal.throwIfAborted()
  return result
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

function keep(key: string, output: string) {
  keepPreviews()
  if (cache.has(key)) return
  cache.set(key, output)
  cacheSize += key.length + output.length
  while (cacheSize > 2_000_000 || cache.size > 100) {
    const first = cache.keys().next().value!
    cacheSize -= first.length + cache.get(first)!.length
    cache.delete(first)
  }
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
  return enqueue(signal, async () => {
    const cached = lookup(key)
    if (cached !== undefined) return cached
    const output = await run<string>({ kind, source, dark, fragment })
    keep(key, output)
    return output
  })
}

/**
 * Turns all of a note into HTML for a PDF, in parts, or only what is below a heading of it.
 * Someone waits for that, so it can take longer than a preview.
 */
export const compilePrint = (source: string, signal: AbortSignal, fragment = '') =>
  enqueue(signal, () => run<string[]>({ kind: 'print', source, fragment }, 60_000))

/**
 * Draws a flowchart that is open for editing, and tells what is in it. Its arrows can be
 * held to sides of the boxes.
 */
export async function drawFlowchart(source: string, dark: boolean, sides: Sides, signal: AbortSignal) {
  if (source.length > limits.mermaid) throw new Error('Source is too large to preview')
  return enqueue(signal, () => run<FlowResult>({ kind: 'flowchart', source, dark, sides }))
}

/**
 * Draws a sequence diagram that is open for editing, and tells what is in it. After a change
 * on the canvas, the ends of bars can go that Mermaid doesn't accept any more.
 */
export async function drawSequence(source: Change, dark: boolean, signal: AbortSignal, mends = false) {
  if (source.text.length > limits.mermaid) throw new Error('Source is too large to preview')
  return enqueue(signal, () => run<SequenceResult>({ kind: 'sequence', source, dark, mends }))
}

/** Keeps the picture of an edited diagram for when it closes. */
export function keepDiagram(source: string, dark: boolean, svg: string) {
  keep(previewKey('mermaid', source, dark)!, svg)
}

// Plain edits keep the live grid. Prepare the same sanitized-on-display
// preview as a normal render for the next visit without replacing the input.
export function primeTable(source: string, signal: AbortSignal) {
  void compile('table', source, signal, false).catch(() => {})
}

/** Prepares a picture or another file to be drawn at once, where it has none yet of its own. */
export async function primeEmbed(source: string, signal: AbortSignal) {
  await compile('embed', source, signal, false).catch(() => {})
}

// Keep the original visible until the edited copy can paint. Use the same
// object URL and compiled Markdown that the replacement widget will read.
export async function primeImage(source: string, url: string, signal: AbortSignal) {
  const image = new Image()
  image.src = url
  await Promise.all([image.decode(), source.startsWith('![') && compile('embed', source, signal, false)])
}
