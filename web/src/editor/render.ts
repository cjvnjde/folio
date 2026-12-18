import DOMPurify from 'dompurify'
import type { EditorProps } from '../types'
import type { Job } from './renderer.worker'
import { action, asset, errorMessage, picture, resolve, svgImage } from './embeds'
import { htmlLimit, htmlPreview, iframePreview } from './htmlPreview'
import './render.css'

export { previewAsset, resolve } from './embeds'

type Block = Exclude<Job['kind'], 'note'> | 'html' | 'interactive' | 'srcdoc'
interface Context {
  editEmbed?: () => void
  comment?: () => void
  props: EditorProps
  path: string
  trail: string[]
  remaining: { notes: number; media: number; formulas: number }
  signal: AbortSignal
}

const limits = {
  mermaid: 24_000,
  math: 4096,
  inlineMath: 4096,
  html: 64_000,
  interactive: htmlLimit,
  srcdoc: htmlLimit,
  table: 64_000,
  embed: 8192,
  note: 128_000,
}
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
    const timer = window.setTimeout(() => stop('Preview took too long'), 5000)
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

async function compiled(
  kind: Job['kind'],
  source: string,
  signal: AbortSignal,
  dark: boolean,
  fragment = '',
) {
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
  void compiled('table', source, signal, false).catch(() => {})
}

function diagram(host: HTMLElement, svg: string, { signal, comment }: Context) {
  const viewport = document.createElement('span')
  viewport.className = 'fr-diagram'
  const image = new Image()
  image.alt = 'Mermaid diagram'
  image.alt = 'Mermaid diagram'
  image.draggable = false
  image.src = svgImage(svg, signal)
  image.onerror = () => errorMessage(viewport, 'Diagram could not be displayed')
  viewport.append(image)
  const controls = document.createElement('span')
  controls.className = 'fr-actions'
  const toggle = action('Expand diagram', () => {
    const expanded = viewport.classList.toggle('fr-expanded')
    toggle.textContent = expanded ? 'Fit diagram' : 'Expand diagram'
    toggle.setAttribute('aria-pressed', String(expanded))
  })
  toggle.setAttribute('aria-pressed', 'false')
  controls.append(toggle)
  if (comment) {
    image.title = 'Comment on diagram'
    image.onclick = (event) => {
      event.stopPropagation()
      if (event.detail < 2) comment()
    }
    controls.append(action('Comment on diagram', comment))
  }
  host.replaceChildren(viewport, controls)
}

async function formula(
  host: HTMLElement,
  kind: 'mermaid' | 'math' | 'inlineMath',
  source: string,
  ctx: Context,
) {
  if (ctx.remaining.formulas-- <= 0) throw new Error('Too many formulas or diagrams to preview')
  const output = await compiled(kind, source, ctx.signal, ctx.props.dark)
  if (kind === 'mermaid') {
    diagram(host, output, ctx)
    return
  }
  // The font bundle is only needed on pages with formulas.
  await import('katex/dist/katex.min.css')
  ctx.signal.throwIfAborted()
  // KaTeX generates its own trusted presentation styles (trust:false). No
  // note-authored HTML goes through this broader math/graphics profile.
  const math = DOMPurify.sanitize(output, {
    USE_PROFILES: { html: true, mathMl: true, svg: true },
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['a', 'style', 'img', 'video', 'audio', 'image', 'use', 'foreignObject'],
    FORBID_ATTR: ['href', 'xlink:href', 'src', 'srcset'],
  })
  if (!math) throw new Error('Cannot display this formula')
  host.replaceChildren(math)
  const formula = host.firstElementChild
  if (!(formula instanceof HTMLElement) || !host.classList.contains('fr-body')) return
  // Measure unscaled KaTeX, including changes when its fonts finish loading.
  // Transforming it doesn't change either observed layout box.
  const observer = new ResizeObserver(() => {
    if (!host.parentElement?.classList.contains('fr-sized')) return
    const scale = Math.min(host.clientWidth / formula.offsetWidth, host.clientHeight / formula.offsetHeight)
    if (Number.isFinite(scale)) formula.style.setProperty('--fr-scale', String(scale))
  })
  observer.observe(host)
  observer.observe(formula)
  ctx.signal.addEventListener('abort', () => observer.disconnect(), { once: true })
}

function linkAction(target: string, wiki: boolean, ctx: Context) {
  return () => ctx.props.onLink(target, wiki, ctx.path)
}

const scheme = /^[a-z][a-z\d+.\-]*:/i
const unsafe = /[\x00-\x1f\\]|^\/\//

function link(target: string, wiki: boolean, ctx: Context) {
  if (!target || unsafe.test(target)) return
  if (scheme.test(target)) {
    if (!/^(https?:\/\/|mailto:)/i.test(target) || !URL.canParse(target)) return
    const url = new URL(target)
    if (url.username || url.password) return
    const anchor = document.createElement('a')
    anchor.href = url.href
    anchor.target = '_blank'
    anchor.rel = 'noreferrer noopener nofollow'
    return anchor
  }
  const button = action('', linkAction(target, wiki, ctx))
  button.className = 'fr-link'
  return button
}

async function embed(host: HTMLElement, node: Element, ctx: Context) {
  const target = node.getAttribute('src')?.trim() ?? ''
  const alt = node.getAttribute('alt') ?? ''
  const widthText = node.getAttribute('width') ?? ''
  const width = /^\d{1,4}$/.test(widthText) ? Number(widthText) : 0
  const { props, signal } = ctx
  if (!target || unsafe.test(target)) throw new Error('Invalid image or embed target')
  if (scheme.test(target)) {
    if (!/^https?:\/\//i.test(target) || !URL.canParse(target))
      throw new Error('Only HTTP and HTTPS images can be loaded remotely')
    const url = new URL(target)
    if (url.username || url.password) throw new Error('Invalid external image URL')
    if (ctx.remaining.media-- <= 0) throw new Error('Too many media previews')
    picture(host, url.href, { alt, width, edit: ctx.editEmbed, comment: ctx.comment }, signal)
    return
  }
  const wiki = node.hasAttribute('data-wiki')
  const matches = resolve(target, wiki, ctx.path, props.entries)
  const open = linkAction(target, wiki, ctx)
  if (matches.length !== 1) {
    errorMessage(host, matches.length ? 'Multiple matches' : 'Not found')
    host.append(action(`${matches.length ? 'Choose' : 'Resolve'} ${target}`, open))
    return
  }
  const [entry] = matches
  if (entry.kind === 'asset') {
    if (ctx.remaining.media-- <= 0) throw new Error('Too many media previews')
    await asset(host, entry, props.assetURL, signal, {
      alt,
      width,
      open,
      edit: ctx.editEmbed,
      comment: ctx.comment,
    })
    return
  }
  const hash = target.indexOf('#')
  const fragment = hash === -1 ? '' : decodeURIComponent(target.slice(hash + 1))
  const key = `${entry.id}#${fragment}`
  const cycle = ctx.trail.includes(key)
  if (cycle || ctx.trail.length >= 5 || ctx.remaining.notes-- <= 0) {
    host.replaceChildren(action(`${cycle ? 'Recursive embed' : 'Embed limit'} · Open ${target}`, open))
    return
  }
  host.className = 'fr-note'
  const header = document.createElement('span')
  header.className = 'fr-actions'
  const title = document.createElement('strong')
  title.textContent = alt || target
  header.append(title, action('Open original', open))
  const body = document.createElement('span')
  body.className = 'fr-projection'
  host.replaceChildren(header, body)
  try {
    if (entry.size > limits.note * 4) throw new Error('Note is too large to preview')
    const doc = entry.id === props.doc.id ? props.doc : await props.read(entry.id)
    signal.throwIfAborted()
    const content = await compiled('note', doc.text, signal, props.dark, fragment)
    markup(
      body,
      content,
      { ...ctx, editEmbed: undefined, comment: undefined, path: entry.path, trail: [...ctx.trail, key] },
      true,
    )
  } catch (err) {
    if (!signal.aborted) errorMessage(body, err)
  }
}

const allowedTags = new Set(
  (
    'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details dfn div dl dt em figcaption figure footer ' +
    'h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr'
  ).split(' '),
)

// A template has an inert owner document: parsing cannot fetch <img>, activate
// custom elements, or submit forms. Never transplant anything from it. Only new
// nodes and validated attributes cross into the live document.
function markup(host: HTMLElement, source: string, ctx: Context, markdown: boolean) {
  const template = document.createElement('template')
  const start = performance.now()
  template.innerHTML = source
  const result = document.createDocumentFragment()
  const pending: (() => void)[] = []
  let count = 0
  function copy(parent: HTMLElement | DocumentFragment, node: Node, depth: number) {
    if (++count > 4000 || depth > 40 || (count % 64 === 0 && performance.now() - start > 80)) {
      throw new Error('Preview is too complex')
    }
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(node.textContent ?? '')
      return
    }
    if (!(node instanceof Element)) return
    const tag = node.localName
    const token = markdown && tag === 'span' && node.getAttribute('data-render')
    const render = token === 'math' || token === 'inlineMath' || token === 'mermaid' ? token : null
    if (tag === 'img' || render) {
      const slot = document.createElement('span')
      slot.className = render === 'inlineMath' ? 'fr-inline' : 'fr-embed'
      parent.append(slot)
      pending.push(() => {
        const task = render ? formula(slot, render, node.textContent ?? '', ctx) : embed(slot, node, ctx)
        void task.catch((err) => {
          if (!ctx.signal.aborted) errorMessage(slot, err)
        })
      })
      return
    }
    const el =
      tag === 'a'
        ? link(node.getAttribute('href')?.trim() ?? '', markdown && node.hasAttribute('data-wiki'), ctx)
        : allowedTags.has(tag)
          ? document.createElement(tag)
          : undefined
    if (!el) {
      const inert = document.createElement('code')
      inert.className = 'fr-inert'
      inert.textContent = node.outerHTML
      parent.append(inert)
      return
    }
    if (node.hasAttribute('title')) el.title = node.getAttribute('title')!
    if (tag === 'details' && node.hasAttribute('open')) el.setAttribute('open', '')
    if (tag === 'ol' && /^-?\d{1,6}$/.test(node.getAttribute('start') ?? ''))
      el.setAttribute('start', node.getAttribute('start')!)
    if (tag === 'td' || tag === 'th') {
      const align = node.getAttribute('align')
      if (align && /^(left|center|right)$/.test(align)) el.style.textAlign = align
      for (const attr of ['colspan', 'rowspan']) {
        const size = Number(node.getAttribute(attr))
        if (Number.isInteger(size) && size > 0 && size <= 100) el.setAttribute(attr, String(size))
      }
    }
    for (const child of node.childNodes) copy(el, child, depth + 1)
    parent.append(el)
  }
  for (const node of template.content.childNodes) copy(result, node, 0)
  host.replaceChildren(result)
  for (const start of pending) start()
}

export function renderBlock(
  host: HTMLElement,
  kind: Block,
  source: string,
  props: EditorProps,
  edit: () => void,
  editing: boolean,
  comment: () => void,
) {
  const controller = new AbortController()
  const { signal } = controller
  const ctx: Context = {
    editEmbed: kind === 'embed' ? edit : undefined,
    comment: kind === 'embed' || kind === 'mermaid' ? comment : undefined,
    props,
    path: props.doc.path,
    signal,
    trail: [`${props.doc.id}#`],
    remaining: { notes: 12, media: 24, formulas: 64 },
  }
  const root = document.createElement('span')
  root.className = `fr-widget fr-${kind}${editing ? ' fr-editing' : ''}`
  const frame = document.createElement('span')
  frame.className = 'fr-frame'
  const body = document.createElement('span')
  body.className = 'fr-body'
  const sourceButton = action(editing ? 'Hide source' : 'Show source', edit)
  sourceButton.classList.add('fr-edit')
  root.onmousedown = (event) => {
    if (event.target instanceof Element && event.target.closest('button,.fr-diagram,.fr-picture'))
      event.preventDefault()
  }
  if (!editing && kind !== 'table') {
    const showSource = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest('button,a,summary,audio,video,iframe,.fr-note')
      )
        return
      event.preventDefault()
      edit()
    }
    body.ondblclick = showSource
    if (props.revealMarkup && kind !== 'mermaid')
      body.onclick = (event) => {
        if (event.detail === 1 && window.getSelection()?.isCollapsed) showSource(event)
      }
    body.addEventListener('folio-edit-source', edit, true)
  }
  frame.append(body)
  root.append(frame, sourceButton)
  host.replaceChildren(root)
  async function draw(cached?: string) {
    signal.throwIfAborted()
    if (source.length > limits[kind]) throw new Error('Source is too large to preview')
    if (cached !== undefined && kind === 'mermaid') diagram(body, cached, ctx)
    else if (cached !== undefined && (kind === 'table' || kind === 'embed')) markup(body, cached, ctx, true)
    else if (kind === 'interactive') body.replaceChildren(htmlPreview(source))
    else if (kind === 'srcdoc') {
      const frame = iframePreview(source)
      if (frame) body.replaceChildren(frame)
      else {
        const code = document.createElement('code')
        code.className = 'fr-inert'
        code.textContent = source
        body.replaceChildren(code)
      }
    } else if (kind === 'html') markup(body, source, ctx, false)
    else if (kind === 'table' || kind === 'embed')
      markup(body, await compiled(kind, source, signal, props.dark), ctx, true)
    else await formula(body, kind, source, ctx)
  }
  function show(cached?: string) {
    root.setAttribute('aria-busy', 'true')
    void draw(cached)
      .catch((err) => {
        if (!signal.aborted) errorMessage(body, err)
      })
      .finally(() => root.removeAttribute('aria-busy'))
  }
  const key = source.length <= limits[kind] && previewKey(kind, source, props.dark)
  const cached = key ? lookup(key) : undefined
  let observer: IntersectionObserver | undefined
  // Let tableEditor attach its observer before the first DOM changes.
  if (cached !== undefined)
    queueMicrotask(() => {
      if (!signal.aborted) show(cached)
    })
  else {
    observer = new IntersectionObserver(
      (records, current) => {
        if (!records.some((entry) => entry.isIntersecting)) return
        current.disconnect()
        show()
      },
      { rootMargin: '500px' },
    )
    observer.observe(root)
  }
  return {
    frame,
    stop() {
      observer?.disconnect()
      controller.abort()
      root.remove()
    },
  }
}
