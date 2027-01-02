import type { Quoted } from '../../markdown/passages'
import type { Document, Entry } from '../../api'
import { htmlImages } from '../../markdown/htmlImages'
import { atWords, isQuote, plainQuote } from '../../markdown/quotes'
import { highlightColorId, safeStyleColor, textColorId } from '../../markdown/textColors'
import { audioPath, canvasPath, sheetPath, textLook, videoPath } from '../../vault/fileTypes'
import { isDictated } from '../../vault/dictated'
import { decodeFragment, missing, nameFor } from '../../vault/links'
import { basename, noteName } from '../../vault/paths'
import { asset, audioEmbed, saveAsset } from '../media/asset'
import { action, fileButtons, showError, showTools, tooLarge, type ShowTools } from '../parts/blockTools'
import { calloutMark } from '../../markdown/callouts'
import { calloutStyle } from '../marks/callouts'
import { compile, compileNote, limits } from './compile'
import { diagram } from '../diagrams/diagram'
import { drawCode } from './drawCode'
import { formula } from '../equations/formula'
import { isPicture, showGalleries } from '../media/gallery'
import { hostedVideo } from '../media/hosted'
import { pagesOf } from '../media/pagesOf'
import { icon } from '../parts/icons'
import { sourceIcon } from '../parts/sourceIcon'
import type { Lookups } from './lookups'
import { picture } from '../media/picture'
import { textFile } from '../files/textFile'
import { sheetWindow } from '../sheet/sheet'
import type { EditorProps } from '../types'
import type { OtherNotes } from '../views/views'
import { expand, fullKind } from '../full/openFile'
import { whiteboard } from '../whiteboard/whiteboard'

/**
 * Draws for a PDF, where nobody can press, play or scroll anything. All of the note shows at
 * once, however much that is.
 */
export interface Print {
  /** Takes down what is still being drawn. */
  wait: (task: Promise<unknown>) => void
  /** A picture, video or sound of another site. */
  web: (
    host: HTMLElement,
    url: URL,
    options: { alt: string; width: number; inline?: boolean },
  ) => Promise<void>
  file: (
    host: HTMLElement,
    entry: Entry,
    options: { alt: string; width: number; inline?: boolean },
  ) => Promise<void>
  /** The HTML of another note, or of the part of it with this heading. */
  note: (text: string, fragment: string) => Promise<string>
  /** What can't be drawn, by its name. */
  name: (host: HTMLElement, name: string) => void
}

/** What a drawn block may do, and how much of it. */
export interface Context {
  /** Gives interactive HTML the tables and values of its note. `input` is the table that it names. */
  connectData?: (input?: string) => MessagePort | undefined
  showTools?: ShowTools
  /** Whether a diagram is open for editing in place of its picture. */
  isOpen?: () => boolean
  /** Opens a diagram over the page for editing. Tells whether it can. */
  expand?: () => Promise<boolean>
  editEmbed?: () => void
  htmlImage?: (slot: HTMLElement, tag: { from: number; to: number }) => Context
  comment?: () => void
  /** Takes a picture to the chat of the note, or a detail of it. */
  toChat?: (part: Pick<Quoted, 'file' | 'frame'>) => void
  draw?: () => void
  /** Writes a link to the file instead. */
  asLink?: () => void
  remove?: () => void
  props: Pick<EditorProps, 'onLink' | 'onTag' | 'dark' | 'entries' | 'read' | 'assetURL'> &
    Partial<
      Pick<EditorProps, 'openAsset' | 'editAsset' | 'onError' | 'voice' | 'editNote' | 'createNote'>
    > & { doc: Pick<Document, 'id' | 'path' | 'text'> }
  path: string
  lookups: Lookups
  trail: string[]
  remaining: { notes: number; media: number; formulas: number }
  signal: AbortSignal
  /** Draws a block of code. Without it, the code is only text. */
  code?: (host: HTMLElement, info: string, source: string, ctx: Context) => Promise<void>
  /** Whether interactive HTML runs, also in the notes that this one shows. Otherwise it is only code. */
  runs?: boolean
  /** Whether an HTML file runs, in a note that another one shows. */
  isPage?: (target: string) => boolean
  /** What dynamic views know of the other notes. */
  others?: OtherNotes
  /** The note that the text is from, if the one of `props` shows it. */
  inside?: Pick<Entry, 'id' | 'path'>
  /** Makes the links, but not those in another note that shows. */
  link?: (target: string, wiki: boolean) => HTMLElement
  /** Renders audio embeds as compact inline pills instead of full-width rows. */
  inline?: boolean
  /** Shows all of it, however much that is. */
  whole?: boolean
  print?: Print
}

/** Draws a formula or a diagram. */
export async function graphic(
  host: HTMLElement,
  kind: 'mermaid' | 'math' | 'inlineMath',
  source: string,
  ctx: Context,
) {
  const { remaining, signal, props } = ctx
  if (remaining.formulas-- <= 0) throw new Error('Too many formulas or diagrams to preview')
  const output = await compile(kind, source, signal, props.dark)
  if (kind === 'mermaid') await diagram(host, output, ctx)
  else await formula(host, output, signal)
}

function linkAction(target: string, wiki: boolean, ctx: Context) {
  return () => ctx.props.onLink(target, wiki, ctx.path)
}

/** Rendered links keep their elements when another note appears or goes away. */
export function refreshLinks(host: HTMLElement, entries: Entry[]) {
  for (const link of host.querySelectorAll<HTMLElement>('.fr-link')) {
    const { noteTarget, wiki, noteSource } = link.dataset
    if (noteSource !== undefined)
      link.classList.toggle('is-missing', missing(noteTarget!, wiki === 'true', noteSource, entries))
  }
}

const scheme = /^[a-z][a-z\d+.\-]*:/i
const unsafe = /[\x00-\x1f\\]|^\/\//

/** What leads to an address, a note or a file, without its words. Nothing if that isn't allowed. */
export function link(target: string, wiki: boolean, ctx: Context) {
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
  const button = action('', () => ctx.props.onLink(target, wiki, ctx.path, button.dataset.quote))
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

/** Whether a file is in a line of text. On a line of its own, a recording is a row as in the note. */
const cells = 'td, th, .folio-cell-part'

export function isInlineSlot(slot: HTMLElement) {
  const box = slot.parentElement?.classList.contains('fr-widget') ? slot.parentElement : slot
  if (box.closest(cells)) return true
  // Behind the marker of a list or a quote, it is a row only without any other lines.
  const marked = !!box.closest('li, blockquote')
  const sharesLine = (side: 'previousSibling' | 'nextSibling') => {
    for (let node = box[side]; node; node = node[side]) {
      if (node instanceof HTMLBRElement && !marked) return false
      if (node instanceof Element || node.textContent?.trim()) return true
    }
    return false
  }
  return sharesLine('previousSibling') || sharesLine('nextSibling')
}

/** Shows what an image element points at: a picture, a video, another file or a note. */
export async function embed(host: HTMLElement, node: Element, ctx: Context) {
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
    if (audioPath.test(url.pathname)) {
      const inline = !!(ctx.inline || isInlineSlot(host))
      host.classList.toggle('fr-audio-line', !inline)
      if (ctx.print) return ctx.print.web(host, url, { alt, width, inline })
      if (ctx.remaining.media-- <= 0) throw new Error('Too many media previews')
      let name = basename(url.pathname) || 'audio'
      try {
        name = decodeURIComponent(name)
      } catch {}
      audioEmbed(
        host,
        {
          name,
          label: alt || undefined,
          url: url.href,
          inline,
          actions: {
            download: () => saveAsset(name, url.href),
            open: linkAction(target, false, ctx),
            comment: ctx.comment,
            asLink: ctx.asLink,
            remove: ctx.remove,
          },
        },
        signal,
      )
      return
    }
    if (ctx.print) return ctx.print.web(host, url, { alt, width })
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
  if (ctx.print && matches.length !== 1) return ctx.print.name(host, alt || target)
  if (matches.length !== 1) {
    showError(host, matches.length ? 'Multiple matches' : 'Not found')
    host.append(action(`${matches.length ? 'Choose' : 'Resolve'} ${target}`, open))
    return
  }
  const [entry] = matches
  if (entry.kind === 'asset') {
    const inline = !!(ctx.inline || isInlineSlot(host))
    host.classList.toggle('fr-audio-line', !inline && audioPath.test(entry.path))
    if (ctx.print) return ctx.print.file(host, entry, { alt, width, inline })
    if (ctx.remaining.media-- <= 0) throw new Error('Too many media previews')
    if (canvasPath.test(entry.path)) return whiteboard(host, entry, ctx)
    if (sheetPath.test(entry.path)) {
      const inside = { ...ctx, path: entry.path }
      return sheetWindow(host, entry, ctx, { open, link: (target, wiki) => link(target, wiki, inside) })
    }
    if (textLook(entry)) return textFile(host, entry, open, ctx)
    const options = {
      alt,
      width,
      inline,
      open,
      edit: ctx.editEmbed,
      allowHtml: !ctx.htmlImage && (!!ctx.editEmbed || (!!ctx.isPage?.(target) && !host.closest(cells))),
      connectData: ctx.connectData,
      comment: ctx.comment,
      toChat: ctx.toChat,
      draw: ctx.draw,
      asLink: ctx.asLink,
      remove: ctx.remove,
      expand:
        ctx.editEmbed && fullKind(entry)
          ? () => expand(host, entry, { connectData: ctx.connectData })
          : undefined,
      showTools: (subject: string, ...buttons: HTMLElement[]) =>
        showTools(host, ctx.showTools, subject, buttons),
    }
    // Only the note itself can take the words of a recording, not one that it shows.
    const voice = ctx.editEmbed && props.voice && { notes: props.voice, note: props.doc.id }
    await asset(host, entry, props.assetURL, signal, options, voice)
    return
  }
  const hash = target.indexOf('#')
  const fragment = hash === -1 ? '' : decodeFragment(target.slice(hash + 1))
  const key = `${entry.id}#${fragment}`
  const cycle = ctx.trail.includes(key)
  if (cycle || ctx.trail.length >= 5 || ctx.remaining.notes-- <= 0) {
    if (ctx.print) return ctx.print.name(host, noteName(entry.path))
    host.replaceChildren(action(`${cycle ? 'Recursive embed' : 'Embed limit'} · Open ${target}`, open))
    return
  }
  host.className = 'fr-note fr-preview'
  host.role = 'group'
  host.ariaLabel = alt || target
  const body = document.createElement('span')
  body.className = 'fr-projection'
  host.replaceChildren(body)
  showTools(host, ctx.showTools, 'embedded note', fileButtons(noteName(entry.path), open))
  try {
    if (!ctx.print && entry.size > limits.note * 4) throw tooLarge('note')
    const doc = entry.id === props.doc.id ? props.doc : await props.read(entry.id)
    signal.throwIfAborted()
    const { entries, assetURL, editAsset } = props
    const { lookups } = ctx
    const pages = ctx.runs
      ? pagesOf(doc.text, signal, { entries, assetURL, editAsset, path: entry.path }, (id, changed) =>
          lookups?.follow(id, changed),
        )
      : undefined
    const content = await (ctx.print
      ? ctx.print.note(doc.text, fragment)
      : compileNote(doc.text, signal, props.dark, fragment))
    markup(
      body,
      content,
      {
        ...ctx,
        showTools: undefined,
        editEmbed: undefined,
        comment: undefined,
        toChat: undefined,
        draw: undefined,
        asLink: undefined,
        remove: undefined,
        htmlImage: undefined,
        link: undefined,
        connectData: pages?.connectData,
        isPage: pages?.isPage,
        code: ctx.print ? ctx.code : drawCode,
        inside: { id: entry.id, path: entry.path },
        path: entry.path,
        trail: [...ctx.trail, key],
      },
      true,
    )
  } catch (err) {
    if (signal.aborted) return
    if (ctx.print) ctx.print.name(body, noteName(entry.path))
    else showError(body, err)
  }
}

const allowedTags = new Set(
  (
    'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details dfn div dl dt em figcaption figure footer ' +
    'h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark ol p pre q rp rt ruby s samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr'
  ).split(' '),
)

// The name in the "[!NOTE]" of a quote, which it takes out of the text.
function calloutName(quote: Element) {
  const text = quote.firstElementChild?.firstChild
  const mark = text?.nodeType === Node.TEXT_NODE && calloutMark.exec(text.textContent!)
  if (!mark) return
  text.textContent = text.textContent!.slice(mark[0].length)
  return mark[1]
}

// Puts an icon and the title in front of the text of a callout. Without a title, the
// name of the type stands in for it.
function callout(el: HTMLElement, name: string) {
  const style = calloutStyle(name)
  el.className = `callout callout-${style.kind}`
  const label = document.createElement('span')
  label.className = 'callout-label'
  const text = el.firstElementChild ?? el
  // The title is what the first line has.
  for (let node = text.firstChild; node && !(node instanceof HTMLBRElement); node = text.firstChild) {
    const end = node instanceof Text ? node.data.indexOf('\n') : -1
    if (end >= 0) {
      const rest = (node as Text).splitText(end)
      rest.data = rest.data.slice(1)
      rest.before(document.createElement('br'))
    }
    label.append(node)
  }
  if (!label.textContent.trim() && !label.childElementCount) {
    const type = document.createElement('span')
    type.className = 'callout-name'
    type.textContent = name
    label.replaceChildren(type)
  }
  label.prepend(icon(style.icon))
  text.prepend(label)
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

/** The place of something in the text that is drawn on its own. */
export interface Slot {
  element: HTMLElement
  kind: 'mermaid' | 'math' | 'inlineMath' | 'embed' | 'code'
  /** What the HTML has there, which is never a part of the page. */
  node: Element
  draw: (ctx: Context) => Promise<void>
}

/**
 * Shows HTML, and tells what is still to be drawn in it.
 *
 * A template has an inert owner document: parsing cannot fetch <img>, activate
 * custom elements, or submit forms. Never transplant anything from it. Only new
 * nodes and validated attributes cross into the live document.
 */
export function place(host: HTMLElement, source: string, ctx: Context, markdown: boolean) {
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
  const slots: Slot[] = []
  let count = 0
  function copy(parent: HTMLElement | DocumentFragment, node: Node, depth: number) {
    const slow = !ctx.whole && (++count > 4000 || (count % 64 === 0 && performance.now() - start > 80))
    if (slow || depth > 40) throw new Error('Preview is too complex')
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
      slots.push({
        element: slot,
        kind: render ?? 'embed',
        node,
        draw(ctx) {
          if (render) return graphic(slot, render, node.textContent ?? '', ctx)
          const range = imageRanges.get(node)
          return embed(slot, node, range && ctx.htmlImage ? ctx.htmlImage(slot, range) : ctx)
        },
      })
      return
    }
    const info = ctx.code && node.getAttribute('data-fence')
    if (typeof info === 'string') {
      const slot = document.createElement('div')
      parent.append(slot)
      slots.push({
        element: slot,
        kind: 'code',
        node,
        draw: (ctx) => ctx.code!(slot, info, node.textContent, ctx),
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
        ? (ctx.link ?? link)(
            node.getAttribute('href')?.trim() ?? '',
            markdown && node.hasAttribute('data-wiki'),
            ctx,
          )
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
    const quote = markdown && tag === 'a' && !ctx.print && !ctx.link && plainQuote(el.title)
    if (quote) {
      // The words show in a card of their own: marks/noteHover.ts.
      el.removeAttribute('title')
      el.dataset.quote = quote
      const address = el.dataset.noteTarget ?? el.getAttribute('href')!
      if (el instanceof HTMLAnchorElement) el.href = atWords(address, quote)
      if (isQuote(quote)) {
        el.classList.add('source-label')
        el.append(sourceIcon(address))
        const name = nameFor(node.textContent, address)
        if (name) node.textContent = name
      }
    }
    if (tag === 'details' && node.hasAttribute('open')) el.setAttribute('open', '')
    if (tag === 'ol' && /^-?\d{1,6}$/.test(node.getAttribute('start') ?? ''))
      el.setAttribute('start', node.getAttribute('start')!)
    if (/^(?:div|p|h[1-6])$/.test(tag)) {
      const align = node.getAttribute('align')?.trim().toLowerCase()
      if (align && /^(?:left|center|right)$/.test(align)) {
        el.dataset.align = align
        el.style.textAlign = align
      }
    }
    if (tag === 'span') {
      const color = safeStyleColor(node.getAttribute('style'), 'color')
      if (color) {
        const id = textColorId(color)
        if (id) el.classList.add(`folio-ink-${id}`)
        else el.style.color = color
      }
    }
    if (tag === 'mark') {
      const bg = safeStyleColor(node.getAttribute('style'), 'background')
      if (bg) {
        const id = highlightColorId(bg)
        if (id) el.classList.add(`folio-hl-${id}`)
        else el.style.backgroundColor = bg
      }
    }
    if (tag === 'td' || tag === 'th') {
      const align = node.getAttribute('align')
      if (align && /^(left|center|right)$/.test(align)) el.style.textAlign = align
      for (const attr of ['colspan', 'rowspan']) {
        const size = Number(node.getAttribute(attr))
        if (Number.isInteger(size) && size > 0 && size <= 100) el.setAttribute(attr, String(size))
      }
    }
    const type = markdown && tag === 'blockquote' && calloutName(node)
    for (const child of node.childNodes) copy(el, child, depth + 1)
    if (type) callout(el, type)
    if (el.className.startsWith('fr-link') && isDictated(el.textContent, el.dataset.noteTarget!)) {
      el.title = el.textContent
      el.setAttribute('aria-label', el.title)
      el.classList.add('folio-mic')
      el.replaceChildren(icon('microphone'))
    }
    parent.append(el)
  }
  for (const node of template.content.childNodes) copy(result, node, 0)
  result.querySelectorAll<HTMLInputElement>('.folio-task').forEach(completed)
  // An empty note is there too. Without anything in its place, it would look like one on its way.
  if (!result.firstChild) result.append(document.createElement('wbr'))
  host.replaceChildren(result)
  if (markdown) showGalleries(host)
  return slots
}

/** Shows HTML with all that is in it. */
export function markup(host: HTMLElement, source: string, ctx: Context, markdown: boolean) {
  for (const { element, node, draw } of place(host, source, ctx, markdown)) {
    const drawn = draw(ctx).catch((err) => {
      if (ctx.signal.aborted) return
      if (ctx.print) ctx.print.name(element, node.textContent || node.getAttribute('alt') || '')
      else showError(element, err)
    })
    ctx.print?.wait(drawn)
  }
}
