import { renderView } from './views'
import DOMPurify from 'dompurify'
import type { EditorProps } from './types'
import { bodyStart } from '../markdown/properties'
import type { Job } from './renderer.worker'
import { blockTools, iconButton, relabel } from './blockTools'
import { calloutMark, calloutStyle } from './callouts'
import { action, asset, showError, picture, svgImage } from './embeds'
import { missing, decodeFragment } from '../vault/links'
import { Lookups } from './lookups'
import { videoPath } from '../vault/fileTypes'
import { htmlPreview, iframePreview } from './htmlPreview'
import { htmlLimit } from '../markdown/htmlLimit'
import { isPicture, showGalleries, type Picture } from './gallery'
import { hostedVideo } from './hosted'
import { reel, showPicture } from './reel'
import { htmlImages } from '../markdown/htmlImages'
import { icon } from './icons'
import './render.css'

export { previewAsset } from './embeds'
export { resolve } from '../vault/links'

type Block = Exclude<Job['kind'], 'note'> | 'gallery' | 'html' | 'interactive' | 'srcdoc' | 'view'
interface Context {
  connectData?: () => MessagePort | undefined
  showTools?: (subject: string, primary?: HTMLButtonElement) => void
  editEmbed?: () => void
  htmlImage?: (slot: HTMLElement, tag: { from: number; to: number }) => Context
  comment?: () => void
  draw?: () => void
  props: Pick<EditorProps, 'onLink' | 'onTag' | 'doc' | 'dark' | 'entries' | 'read' | 'assetURL'>
  path: string
  lookups: Lookups
  trail: string[]
  remaining: { notes: number; media: number; formulas: number }
  signal: AbortSignal
}

const limits = {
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
  void compiled('table', source, signal, false).catch(() => {})
}

// Keep the original visible until the edited copy can paint. Use the same
// object URL and compiled Markdown that the replacement widget will read.
export async function primeImage(source: string, url: string, signal: AbortSignal) {
  const image = new Image()
  image.src = url
  await Promise.all([image.decode(), source.startsWith('![') && compiled('embed', source, signal, false)])
}

function diagram(host: HTMLElement, svg: string, { signal, showTools }: Context) {
  const viewport = document.createElement('span')
  viewport.className = 'fr-diagram'
  const image = new Image()
  image.alt = 'Mermaid diagram'
  // Reserve the final aspect ratio before the SVG blob decodes.
  const box = /viewBox=["']([^"']+)/.exec(svg)?.[1].trim().split(/[ ,]+/).map(Number)
  if (box && box[2] > 0 && box[3] > 0) {
    image.style.aspectRatio = box[2] + ' / ' + box[3]
    // Text in the diagram has the size of the page's text, unless that is too wide.
    image.style.setProperty('--natural', `min(${box[2]}px, ${box[2] / box[3]} * 60dvh)`)
  }
  image.draggable = false
  image.src = svgImage(svg, signal)
  image.onerror = () => showError(viewport, 'Diagram could not be displayed')
  viewport.append(image)
  // Wheel scrolling belongs to the page. Only an intentional drag pans a
  // magnified diagram, even when the pointer leaves the preview.
  let dragged = false,
    x = 0,
    y = 0
  viewport.onpointerdown = (event) => {
    if (!event.isPrimary || event.button !== 0) return
    dragged = false
    if (!viewport.classList.contains('fr-expanded')) return
    const startX = x,
      startY = y
    viewport.setPointerCapture(event.pointerId)
    viewport.onpointermove = (move) => {
      if (move.pointerId !== event.pointerId) return
      const dx = move.clientX - event.clientX,
        dy = move.clientY - event.clientY
      if (!dragged && Math.hypot(dx, dy) < 3) return
      dragged = true
      x = startX + dx
      y = startY + dy
      image.style.transform = `translate3d(calc(-25% + ${x}px), ${y}px, 0)`
    }
    viewport.onlostpointercapture = () => {
      viewport.onpointermove = null
    }
  }
  viewport.onclick = viewport.ondblclick = (event) => {
    if (dragged) event.stopPropagation()
  }
  function expand() {
    // A small diagram grows to the width of the page.
    const filled = viewport.classList.contains('fr-filled')
    if (
      filled ||
      (!host.closest('.fr-sized') && viewport.offsetWidth < host.closest('.fr-widget')!.clientWidth - 1)
    ) {
      viewport.classList.toggle('fr-filled')
      return label(!filled)
    }
    const height = viewport.offsetHeight
    const expanded = viewport.classList.toggle('fr-expanded')
    viewport.style.height = expanded ? height + 'px' : ''
    x = y = 0
    image.style.transform = expanded ? 'translateX(-25%)' : ''
    label(expanded)
  }
  function label(expanded: boolean) {
    if (expanded) relabel(toggle, 'Fit diagram', 'minimize')
    else relabel(toggle, 'Expand diagram', 'maximize')
    toggle.setAttribute('aria-pressed', String(expanded))
  }
  const toggle = iconButton('Expand diagram', 'maximize', expand)
  toggle.setAttribute('aria-pressed', 'false')
  host.replaceChildren(viewport)
  if (showTools) showTools('diagram', toggle)
  else {
    host.classList.add('fr-diagram-preview')
    host.prepend(blockTools('diagram', { primary: toggle }))
  }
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
  button.classList.toggle('is-missing', missing(target, wiki, ctx.path, ctx.props.entries))
  button.dataset.noteTarget = target
  button.dataset.wiki = String(wiki)
  button.dataset.noteSource = ctx.path
  return button
}

function tagButton(name: string, ctx: Context) {
  const button = action('', () => ctx.props.onTag(name))
  button.className = 'folio-tag'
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
      throw new Error('Only HTTP and HTTPS images and videos can be loaded remotely')
    const url = new URL(target)
    if (url.username || url.password) throw new Error('Invalid external URL')
    if (ctx.remaining.media-- <= 0) throw new Error('Too many media previews')
    picture(
      host,
      url.href,
      {
        alt,
        width,
        video: videoPath.test(url.pathname),
        hosted: hostedVideo(url.href),
        open: linkAction(target, false, ctx),
        edit: ctx.editEmbed,
        comment: ctx.comment,
      },
      signal,
    )
    return
  }
  const wiki = node.hasAttribute('data-wiki')
  const matches = ctx.lookups.find(target, wiki, ctx.path, props.entries)
  const open = linkAction(target, wiki, ctx)
  if (matches.length !== 1) {
    showError(host, matches.length ? 'Multiple matches' : 'Not found')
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
      allowHtml: !ctx.htmlImage && !!ctx.editEmbed,
      connectData: ctx.connectData,
      comment: ctx.comment,
      draw: ctx.draw,
    })
    return
  }
  const hash = target.indexOf('#')
  const fragment = hash === -1 ? '' : decodeFragment(target.slice(hash + 1))
  const key = `${entry.id}#${fragment}`
  const cycle = ctx.trail.includes(key)
  if (cycle || ctx.trail.length >= 5 || ctx.remaining.notes-- <= 0) {
    host.replaceChildren(action(`${cycle ? 'Recursive embed' : 'Embed limit'} · Open ${target}`, open))
    return
  }
  ctx.showTools?.('embedded note')
  host.className = 'fr-note'
  const header = document.createElement('span')
  header.className = 'fr-actions'
  const title = document.createElement('strong')
  title.textContent = alt || target
  header.append(title)
  header.append(action('Open original', open))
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
      {
        ...ctx,
        showTools: undefined,
        editEmbed: undefined,
        connectData: undefined,
        comment: undefined,
        draw: undefined,
        htmlImage: undefined,
        path: entry.path,
        trail: [...ctx.trail, key],
      },
      true,
    )
  } catch (err) {
    if (!signal.aborted) showError(body, err)
  }
}

const allowedTags = new Set(
  (
    'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details dfn div dl dt em figcaption figure footer ' +
    'h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr'
  ).split(' '),
)

// Turns the "[!NOTE]" of a quote into the label of a callout, on a line of its
// own with any title.
function callout(quote: Element, el: HTMLElement) {
  const text = quote.firstElementChild?.firstChild
  const mark = text?.nodeType === Node.TEXT_NODE && calloutMark.exec(text.textContent!)
  if (!mark) return
  const style = calloutStyle(mark[1])
  el.className = `callout callout-${style.kind}`
  const label = document.createElement('span')
  label.className = 'callout-label'
  const name = document.createElement('span')
  name.className = 'callout-name'
  name.textContent = mark[1]
  label.append(icon(style.icon), name)
  const [title, ...lines] = text.textContent!.slice(mark[0].length).split('\n')
  text.textContent = lines.join('\n')
  if (title) text.before(' ' + title)
  if (lines.length) text.before(document.createElement('br'))
  return label
}

// Strikes the text of a finished task, but not the list or lines below it.
function completed(box: HTMLInputElement) {
  if (!box.checked) return
  const text = document.createElement('span')
  text.className = 'folio-completed'
  const end = 'ul, ol, p, blockquote, pre, table, hr, div, details, h1, h2, h3, h4, h5, h6, br'
  while (box.nextSibling && !(box.nextSibling instanceof Element && box.nextSibling.matches(end)))
    text.append(box.nextSibling)
  if (text.firstChild instanceof Text) text.firstChild.data = text.firstChild.data.trimStart()
  box.after(' ', text)
}

// A template has an inert owner document: parsing cannot fetch <img>, activate
// custom elements, or submit forms. Never transplant anything from it. Only new
// nodes and validated attributes cross into the live document.
function markup(host: HTMLElement, source: string, ctx: Context, markdown: boolean) {
  const template = document.createElement('template')
  const start = performance.now()
  template.innerHTML = source
  // Match the parsed tags to inert elements before copying only allowed
  // nodes. A skipped element must never shift later image anchors.
  const imageRanges = new Map<Element, { from: number; to: number }>()
  if (ctx.htmlImage) {
    const tags = htmlImages(source)
    const nodes = template.content.querySelectorAll('img')
    if (tags.length === nodes.length)
      nodes.forEach((node, i) => {
        if (tags[i].src === node.getAttribute('src')) imageRanges.set(node, tags[i])
      })
  }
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
      if (markdown && !render && isPicture(node.getAttribute('src') ?? '')) slot.dataset.picture = ''
      parent.append(slot)
      pending.push(() => {
        const range = imageRanges.get(node)
        const task = render
          ? formula(slot, render, node.textContent ?? '', ctx)
          : embed(slot, node, range && ctx.htmlImage ? ctx.htmlImage(slot, range) : ctx)
        void task.catch((err) => {
          if (!ctx.signal.aborted) showError(slot, err)
        })
      })
      return
    }
    if (markdown && tag === 'input' && node.getAttribute('type') === 'checkbox') {
      const box = document.createElement('input')
      box.className = 'folio-task'
      box.type = 'checkbox'
      box.disabled = true
      box.checked = node.hasAttribute('checked')
      box.setAttribute('aria-label', box.checked ? 'Completed task' : 'Incomplete task')
      parent.append(box)
      return
    }
    const name = markdown && node.localName === 'a' && node.getAttribute('data-tag')
    const el = name
      ? tagButton(name, ctx)
      : tag === 'a'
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
    if (markdown && node.hasAttribute('data-blank')) el.className = 'folio-field'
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
    const label = markdown && tag === 'blockquote' && callout(node, el)
    for (const child of node.childNodes) copy(el, child, depth + 1)
    if (label) (el.firstElementChild ?? el).prepend(label)
    parent.append(el)
  }
  for (const node of template.content.childNodes) copy(result, node, 0)
  result.querySelectorAll<HTMLInputElement>('.folio-task').forEach(completed)
  host.replaceChildren(result)
  if (markdown) showGalleries(host)
  for (const start of pending) start()
}

interface Gallery {
  pictures: Picture[]
  left: number
  scrolled: (left: number) => void
}

// Pictures side by side. The syntax tree already knows them, so an edit can
// draw them again at once.
function gallery(host: HTMLElement, { pictures, left, scrolled }: Gallery, ctx: Context) {
  const { signal } = ctx
  const strip = document.createElement('span')
  strip.className = 'fr-strip'
  // Elements of an inert document don't load anything themselves.
  const inert = document.createElement('template').content.ownerDocument
  const slots = pictures.map((one) => {
    const node = inert.createElement('img')
    for (const [key, value] of Object.entries({
      src: one.target,
      alt: one.alt,
      width: String(one.width || ''),
    }))
      node.setAttribute(key, value)
    if (one.wiki) node.setAttribute('data-wiki', '')
    const slot = document.createElement('span')
    slot.className = 'fr-embed'
    strip.append(slot)
    void embed(slot, node, ctx.htmlImage!(slot, one)).catch((err) => {
      if (!signal.aborted) showError(slot, err)
    })
    return slot
  })
  host.replaceChildren(reel(strip))
  // The pictures make room as they arrive. Until then, keep the old place.
  const settle = new ResizeObserver(() => {
    strip.scrollTo({ left, behavior: 'instant' })
    const current = strip.querySelector<HTMLElement>('.fr-current-picture')
    if (current) showPicture(current)
  })
  const done = () => settle.disconnect()
  for (const slot of slots) settle.observe(slot)
  setTimeout(done, 1500)
  signal.addEventListener('abort', done, { once: true })
  for (const type of ['wheel', 'pointerdown'])
    strip.addEventListener(type, done, { passive: true, once: true })
  strip.addEventListener('scroll', () => scrolled(strip.scrollLeft), { passive: true })
}

// Historical versions use the same inert markup renderer as embedded notes.
// Never mount an editable buffer, comment handlers or resize controls here.
export function renderVersion(host: HTMLElement, props: Context['props']) {
  const controller = new AbortController()
  const { signal } = controller
  const { doc } = props
  host.replaceChildren()
  void compiled('note', doc.text, signal, props.dark)
    .then((content) => {
      signal.throwIfAborted()
      markup(
        host,
        content,
        {
          props,
          path: doc.path,
          lookups: new Lookups(),
          signal,
          trail: [doc.id + '#'],
          remaining: { notes: 12, media: 24, formulas: 64 },
        },
        true,
      )
    })
    .catch(() => {
      if (signal.aborted) return
      const pre = document.createElement('pre')
      pre.textContent = doc.text
      host.replaceChildren(pre)
    })
  return () => controller.abort()
}

export function renderBlock(
  host: HTMLElement,
  kind: Block,
  source: string,
  props: EditorProps,
  edit: () => void,
  editing: boolean,
  interact: (action: 'select' | 'comment' | 'draw', range?: { from: number; to: number }) => void,
  connect: (signal: AbortSignal) => MessagePort | undefined,
  strip?: Gallery,
  lookups = new Lookups(),
) {
  const comment = () => interact('comment')
  const controller = new AbortController()
  const { signal } = controller
  const ctx: Context = {
    connectData: () => connect(signal),
    editEmbed: kind === 'embed' ? edit : undefined,
    comment: kind === 'embed' ? comment : undefined,
    draw: kind === 'embed' ? () => interact('draw') : undefined,
    props,
    path: props.doc.path,
    lookups,
    signal,
    trail: [`${props.doc.id}#`],
    remaining: { notes: 12, media: Math.max(24, strip?.pictures.length ?? 0), formulas: 64 },
  }
  const root = document.createElement('span')
  root.className = `fr-widget fr-${kind}${editing ? ' fr-editing' : ''}`
  const frame = document.createElement('span')
  frame.className = 'fr-frame'
  const body = document.createElement('span')
  body.className = 'fr-body'
  frame.append(body)
  root.append(frame)
  if (kind === 'inlineMath') {
    root.append(blockTools('formula', { edit, editing }))
  } else {
    const subject = {
      mermaid: 'diagram',
      math: 'formula',
      table: 'table',
      view: 'dynamic view',
      interactive: 'HTML preview',
      srcdoc: 'HTML preview',
      html: 'HTML block',
      embed: 'attachment',
      gallery: 'gallery',
    }[kind]
    // Source stays reachable even if the renderer fails. Once the content
    // resolves, specialize the actions for the actual embed or diagram.
    const tools = blockTools(subject, { comment, edit, editing })
    frame.prepend(tools)
    if (kind === 'mermaid' || kind === 'embed')
      ctx.showTools = (name, primary) =>
        tools.replaceWith(blockTools(name, { comment, primary, edit, editing }))
  }
  // Only the image under the pointer owns the comment, even inside a figure,
  // a gallery or a multi-image HTML block. Never let a raw tag opt into
  // scripted embeds.
  if (kind === 'gallery' || (kind === 'html' && /<img\b/i.test(source))) {
    ctx.htmlImage = (slot, tag) => {
      slot.dataset.imageOffset = String(tag.from)
      slot.classList.toggle('fr-current-picture', host.dataset.selectedOffset === String(tag.from))
      bind(slot, tag)
      return {
        ...ctx,
        editEmbed: edit,
        comment: () => interact('comment', tag),
        draw: () => interact('draw', tag),
      }
    }
  }
  function bind(element: HTMLElement, range?: { from: number; to: number }) {
    const accepts = (event: MouseEvent) =>
      event.target instanceof Element && !event.target.closest('button, a, summary, .fr-projection')
    if (range) element.dataset.imageLength = String(range.to - range.from)
    element.addEventListener('click', (event) => {
      if (!accepts(event) || event.detail > 1 || event.button !== 0) return
      // The space beside a centered formula isn't part of it.
      if (kind === 'math' && !(event.target as Element).closest('.katex-base')) return
      if (kind !== 'mermaid' && kind !== 'math' && !(event.target as Element).closest('.fr-picture, canvas'))
        return
      event.preventDefault()
      event.stopPropagation()
      interact('select', range)
    })
  }
  if (kind === 'embed' || kind === 'mermaid' || kind === 'math') bind(body)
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
    // A gallery is as wide as the page, so most of it can be empty.
    if (kind !== 'gallery') body.ondblclick = showSource
    if (props.revealMarkup && kind !== 'mermaid' && kind !== 'math')
      body.onclick = (event) => {
        if (!event.defaultPrevented && event.detail === 1 && window.getSelection()?.isCollapsed)
          showSource(event)
      }
    body.addEventListener('folio-edit-source', edit, true)
  }
  host.replaceChildren(root)
  async function draw(cached?: string) {
    signal.throwIfAborted()
    if (source.length > limits[kind]) throw new Error('Source is too large to preview')
    if (kind === 'gallery') gallery(body, strip!, ctx)
    else if (cached !== undefined && kind === 'mermaid') diagram(body, cached, ctx)
    else if (cached !== undefined && (kind === 'table' || kind === 'embed')) markup(body, cached, ctx, true)
    else if (kind === 'view') await renderView(body, source, props, signal)
    else if (kind === 'interactive') body.replaceChildren(htmlPreview(source, ctx.connectData))
    else if (kind === 'srcdoc') {
      const frame = iframePreview(source, ctx.connectData)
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
        if (!signal.aborted) showError(body, err)
      })
      .finally(() => {
        lookups.complete = true
        root.removeAttribute('aria-busy')
      })
  }
  const key = source.length <= limits[kind] && previewKey(kind, source, props.dark)
  const cached = key ? lookup(key) : undefined
  let observer: IntersectionObserver | undefined
  // Let tableEditor attach its observer before the first DOM changes.
  if (
    cached !== undefined ||
    kind === 'gallery' ||
    (kind === 'html' && /^\s*<img\b/i.test(source) && !/https?:/i.test(source))
  )
    queueMicrotask(() => {
      if (!signal.aborted) show(cached)
    })
  else {
    // Watch the whole host, including the height it reserves while loading.
    // Its first line can be off screen while the rest of it is visible.
    const watch = () => {
      if (signal.aborted) return
      observer = new IntersectionObserver(
        (records, current) => {
          if (!records.some((entry) => entry.isIntersecting)) return
          current.disconnect()
          show()
        },
        // The scroller clips its content, so measure the margin against it.
        { root: host.closest('.cm-scroller'), rootMargin: '1500px 0px' },
      )
      observer.observe(host)
    }
    if (host.isConnected) watch()
    else requestAnimationFrame(watch)
  }
  return {
    frame,
    stop: () => {
      observer?.disconnect()
      controller.abort()
      root.remove()
    },
  }
}
