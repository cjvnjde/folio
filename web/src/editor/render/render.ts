import { keyboardClosed } from '../../ui/typing'
import { blockTools, iconButton, showError } from '../parts/blockTools'
import { compile, compiled, limits } from './compile'
import { diagram } from '../diagrams/diagram'
import { renderChart, type FollowTable } from '../charts/drawChart'
import { renderView } from '../views/drawView'
import type { Embedded, Picture } from '../media/gallery'
import { htmlPreview, iframePreview } from '../media/htmlPreview'
import { Lookups } from './lookups'
import type { Point } from '../equations/equationWidget'
import { embed, graphic, markup, type Context } from './markup'
import { reel, showPicture } from '../media/reel'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'
import type { KeepSettings } from '../views/viewSettings'
import type { OtherNotes } from '../views/views'
import { arriveSoftly } from './waiting'
import './render.css'

export type Block = Exclude<keyof typeof limits, 'note'>

interface Gallery {
  pictures: Picture[]
  left: number
  scrolled: (left: number) => void
}

// Shows a file in a place of its own. The syntax tree already knows what its Markdown says, so
// it is there at once, or at least the room for it.
function slotFor(one: Embedded, parent: HTMLElement, within: (slot: HTMLElement) => Context) {
  // Elements of an inert document don't load anything themselves.
  const node = document.createElement('template').content.ownerDocument.createElement('img')
  for (const [key, value] of Object.entries({
    src: one.target,
    alt: one.alt,
    width: String(one.width || ''),
  }))
    node.setAttribute(key, value)
  if (one.wiki) node.setAttribute('data-wiki', '')
  const slot = document.createElement('span')
  slot.className = 'fr-embed'
  parent.append(slot)
  const ctx = within(slot)
  void embed(slot, node, ctx).catch((err) => {
    if (!ctx.signal.aborted) showError(slot, err)
  })
  return slot
}

// Pictures side by side.
function gallery(host: HTMLElement, { pictures, left, scrolled }: Gallery, ctx: Context) {
  const { signal } = ctx
  const strip = document.createElement('span')
  strip.className = 'fr-strip'
  const slots = pictures.map((one) => slotFor(one, strip, (slot) => ctx.htmlImage!(slot, one)))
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

function inert(source: string) {
  const code = document.createElement('code')
  code.className = 'fr-inert'
  code.textContent = source
  return code
}

// Historical versions use the same inert markup renderer as embedded notes.
// Never mount an editable buffer, comment handlers or resize controls here.
export function renderVersion(host: HTMLElement, props: Context['props']) {
  const controller = new AbortController()
  const { signal } = controller
  const { doc } = props
  host.replaceChildren()
  void compile('note', doc.text, signal, props.dark)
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

/** Whether it is a part of a line of text, however much of the line it takes. */
export const inText = (kind: Block) => kind === 'inlineMath' || kind === 'inlineHtml'

/** What tooltips and menus call each block. */
export const subjects: Record<Block, string> = {
  mermaid: 'diagram',
  math: 'equation',
  inlineMath: 'equation',
  table: 'table',
  view: 'view',
  chart: 'chart',
  interactive: 'HTML preview',
  srcdoc: 'HTML preview',
  html: 'HTML block',
  inlineHtml: 'HTML element',
  embed: 'attachment',
  gallery: 'gallery',
}

async function draw(
  body: HTMLElement,
  kind: Exclude<Block, 'gallery' | 'embed'>,
  source: string,
  cached: string | undefined,
  ctx: Context,
  others?: OtherNotes,
  keep?: KeepSettings,
  follow?: FollowTable,
) {
  const { props, signal, connectData } = ctx
  switch (kind) {
    case 'view':
      return renderView(body, source, props, signal, others, keep)
    case 'chart':
      return renderChart(body, source, signal, follow)
    case 'interactive':
      return body.replaceChildren(htmlPreview(source, connectData))
    case 'srcdoc':
      return body.replaceChildren(iframePreview(source, connectData) ?? inert(source))
    case 'html':
    case 'inlineHtml':
      return markup(body, source, ctx, false)
    case 'table':
      return markup(body, cached ?? (await compile(kind, source, signal, props.dark)), ctx, true)
    default:
      if (cached !== undefined && kind === 'mermaid') await diagram(body, cached, ctx)
      else await graphic(body, kind, source, ctx)
  }
}

// Calls back once the host is on screen, or close to it.
function whenNear(host: HTMLElement, signal: AbortSignal, near: () => void) {
  // Watch the whole host, including the height it reserves while loading.
  // Its first line can be off screen while the rest of it is visible.
  const watch = () => {
    if (signal.aborted) return
    const observer = new IntersectionObserver(
      (records) => {
        if (!records.some((entry) => entry.isIntersecting)) return
        observer.disconnect()
        near()
      },
      // The scroller clips its content, so measure the margin against it.
      { root: host.closest('.cm-scroller'), rootMargin: '1500px 0px' },
    )
    observer.observe(host)
    signal.addEventListener('abort', () => observer.disconnect(), { once: true })
  }
  if (host.isConnected) watch()
  else requestAnimationFrame(watch)
}

/** What a block asks the editor for. */
type Interact = (action: 'select' | 'comment' | 'draw' | 'link' | 'remove', range?: Span) => void

// A click on a formula opens it at the clicked place.
function opensFormula(frame: HTMLElement, body: HTMLElement, edit: (point: Point) => void) {
  frame.addEventListener('click', (event) => {
    const target = event.target as Element
    if (event.button !== 0) return
    if (target.closest('.fr-grip')) {
      // The grips cover most of a short formula. They were only pressed, and not
      // dragged, if it still has its own size.
      if (!event.detail || frame.classList.contains('fr-sized')) return
    } else if (!body.contains(target)) return
    // The space beside a centered formula isn't part of it.
    else if (body.querySelector('.katex') && !target.closest('.katex-base')) return
    event.preventDefault()
    event.stopPropagation()
    edit({ x: event.clientX, y: event.clientY })
  })
}

// A click on a dynamic view or a chart opens its toolbar, unless it selects some of the text.
function opensTools(body: HTMLElement, open: () => void) {
  body.addEventListener('mousedown', (event) => {
    // The note would take the focus, and a phone would show its keyboard.
    if (keyboardClosed()) event.preventDefault()
  })
  body.addEventListener('click', (event) => {
    if (event.button !== 0 || event.detail > 1 || (event.target as Element).closest('button')) return
    if (window.getSelection()?.isCollapsed === false) return
    event.preventDefault()
    event.stopPropagation()
    open()
  })
}

// A click on a picture, a canvas or a diagram selects its Markdown, and in Source one on a
// formula does too.
function selects(element: HTMLElement, kind: Block, interact: Interact, range?: Span) {
  if (range) element.dataset.imageLength = String(range.to - range.from)
  element.addEventListener('click', (event) => {
    const { target } = event
    if (!(target instanceof Element) || event.detail > 1 || event.button !== 0) return
    if (target.closest('button, a, summary, .fr-projection')) return
    // The space beside a centered formula isn't part of it.
    if (kind === 'math' && !target.closest('.katex-base')) return
    if (kind !== 'mermaid' && kind !== 'math' && !target.closest('.fr-picture, .fr-whiteboard, canvas'))
      return
    event.preventDefault()
    event.stopPropagation()
    interact('select', range)
  })
}

// A double click opens the Markdown, or a single one while the marks around
// formatted text show.
function opensSource(body: HTMLElement, kind: Block, edit: () => void, revealMarkup: boolean) {
  const showSource = (event: MouseEvent) => {
    if ((event.target as Element).closest('button,a,summary,audio,video,iframe,.fr-note,.fr-text')) return
    event.preventDefault()
    edit()
  }
  // A gallery is as wide as the page, so most of it can be empty.
  if (kind !== 'gallery') body.ondblclick = showSource
  // An iPhone sends no double click for an element in the text, so there a tap is enough, as it
  // is for a formula.
  let touched = false
  if (kind === 'inlineHtml')
    body.addEventListener('pointerdown', ({ pointerType }) => (touched = pointerType === 'touch'))
  if (kind !== 'mermaid')
    body.onclick = (event) => {
      if (!revealMarkup && !touched) return
      if (!event.defaultPrevented && event.detail === 1 && window.getSelection()?.isCollapsed)
        showSource(event)
    }
  body.addEventListener('folio-edit-source', edit, true)
}

interface BlockOptions {
  kind: Block
  source: string
  props: EditorProps
  /** Shows the Markdown, or hides it while `editing`. Opens a formula where it was clicked. */
  edit?: (point?: Point) => void
  editing?: boolean
  /** Opens the toolbar of a dynamic view or a chart. */
  openTools?: () => void
  /** For a diagram that opens for editing with a click. Tells whether it is open now. */
  isOpen?: () => boolean
  /** Opens that diagram over the page. Tells whether it can. */
  expand?: () => Promise<boolean>
  interact: Interact
  /** Gives an HTML preview a table of the note, until the signal. */
  connect: (signal: AbortSignal) => MessagePort | undefined
  /** Tells a chart what its table has. */
  follow?: FollowTable
  /** What a gallery shows. */
  strip?: Gallery
  /** The file that an embed shows. */
  shows?: Embedded
  /** Renders audio embeds as compact inline pills instead of full-width rows. */
  inline?: boolean
  /** Takes down which files of the vault the block uses. */
  lookups?: Lookups
  /** What dynamic views know of the other notes. */
  others?: OtherNotes
  keep?: KeepSettings
  /** Runs each time the block was drawn. */
  onShown?: () => void
}

/** Draws a block into `host` with its tools, once it is on screen or close to it. */
export function renderBlock(
  host: HTMLElement,
  {
    kind,
    source,
    props,
    edit = () => {},
    editing = false,
    openTools,
    isOpen,
    expand,
    interact,
    connect,
    follow,
    strip,
    shows,
    inline,
    lookups = new Lookups(),
    others,
    keep,
    onShown,
  }: BlockOptions,
) {
  const comment = () => interact('comment')
  const controller = new AbortController()
  const { signal } = controller
  const ctx: Context = {
    ...(kind === 'embed' && {
      editEmbed: edit,
      comment,
      draw: () => interact('draw'),
      asLink: () => interact('link'),
      remove: () => interact('remove'),
      inline,
    }),
    connectData: () => connect(signal),
    toChat:
      props.comments && props.onFilePassage
        ? (part) => props.onFilePassage!({ from: 0, to: 0, quote: '', image: true, ...part })
        : undefined,
    props,
    isOpen,
    expand,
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
  const isFormula = kind === 'math' || kind === 'inlineMath'
  // Tools would cover the words around it.
  if (!inText(kind)) {
    // Source stays reachable even if the renderer fails. Once the content
    // resolves, specialize the actions for the actual embed or diagram.
    let tools = blockTools(subjects[kind], {
      comment,
      primary: openTools && [iconButton('Edit ' + subjects[kind], 'sliders', openTools)],
      edit: isFormula ? undefined : edit,
      editing,
    })
    frame.prepend(tools)
    if (kind === 'mermaid' || kind === 'embed')
      ctx.showTools = (name, ...primary) => {
        const asLink = editing ? undefined : ctx.asLink
        const next = blockTools(name, { comment, asLink, primary, edit, editing })
        tools.replaceWith(next)
        tools = next
      }
  }
  // Only the image under the pointer owns the comment, even inside a figure,
  // a gallery or a multi-image HTML block. Never let a raw tag opt into
  // scripted embeds.
  if (kind === 'gallery' || (kind === 'html' && /<img\b/i.test(source)))
    ctx.htmlImage = (slot, tag) => {
      slot.dataset.imageOffset = String(tag.from)
      slot.classList.toggle('fr-current-picture', host.dataset.selectedOffset === String(tag.from))
      selects(slot, kind, interact, tag)
      return {
        ...ctx,
        editEmbed: edit,
        comment: () => interact('comment', tag),
        draw: () => interact('draw', tag),
      }
    }
  if (isFormula && !props.source) opensFormula(frame, body, edit)
  else if (kind === 'embed' || (kind === 'mermaid' && !isOpen) || kind === 'math')
    selects(body, kind, interact)
  root.onmousedown = (event) => {
    if ((event.target as Element).closest('button,.fr-diagram,.fr-picture')) event.preventDefault()
  }
  if (openTools) opensTools(body, openTools)
  if (!editing && !isFormula && kind !== 'table' && !isOpen)
    opensSource(body, kind, edit, props.revealMarkup && !openTools)
  host.replaceChildren(root)
  arriveSoftly(root, signal)

  let near = false
  async function show(cached?: string) {
    if (signal.aborted) return
    near = true
    if (isOpen?.()) return
    root.setAttribute('aria-busy', 'true')
    try {
      if (source.length > limits[kind]) throw new Error('Source is too large to preview')
      if (kind === 'gallery') gallery(body, strip!, ctx)
      else if (kind === 'embed') {
        body.replaceChildren()
        slotFor(shows!, body, () => ctx)
      } else await draw(body, kind, source, cached, ctx, others, keep, follow)
    } catch (err) {
      if (!signal.aborted) showError(body, err)
    }
    lookups.complete = true
    root.removeAttribute('aria-busy')
    if (!signal.aborted) onShown?.()
  }
  const cached = compiled(kind, source, props.dark)
  const ready =
    cached !== undefined ||
    kind === 'gallery' ||
    kind === 'embed' ||
    kind === 'inlineHtml' ||
    (kind === 'html' && /^\s*<img\b/i.test(source) && !/https?:/i.test(source))
  // Let tableEditor attach its observer before the first DOM changes.
  if (ready) queueMicrotask(() => void show(cached))
  else whenNear(host, signal, () => void show())
  return {
    frame,
    body,
    /** Shows a dynamic view or a chart with other settings, or an edited diagram. */
    redraw: async (next: string, props: EditorProps) => {
      source = next
      ctx.props = props
      ctx.remaining.formulas = 64
      if (near) await show(kind === 'mermaid' ? compiled(kind, next, props.dark) : undefined)
    },
    stop: () => {
      controller.abort()
      root.remove()
    },
  }
}
