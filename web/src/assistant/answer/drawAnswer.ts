import type { Passage } from '../../api'
import { chatAt } from '../../chats/links'
import { colored, coloredBlock } from '../../editor/files/codeText'
import { blockTools, copyButton, showTools } from '../../editor/parts/blockTools'
import { Lookups } from '../../editor/render/lookups'
import { isInlineSlot, place, type Context, type Slot } from '../../editor/render/markup'
import { blockClasses, drawBlock } from '../../editor/render/drawCode'
import { readBlock } from '../../editor/render/source'
import { OtherNotes } from '../../editor/views/views'
import { audioPath } from '../../vault/fileTypes'
import { answerHTML, making } from '../message/answerMarkdown'
import { labelChats } from '../message/chatLabel'
import type { ContextFiles } from '../message/context'
import { growTo } from './growTo'
import { labelNames } from '../message/messageMarkdown'
import { labelParts } from '../message/parts'
import { labelSource } from '../message/sources'
import type { Subject } from '../state/types'
import '../../editor/render/render.css'

/** What an answer shows of the app around it, and what it can do there. */
export type Around = Omit<Context['props'], 'doc'> & {
  /** Where the chat belongs. The text is in none, so this is only for the links in it. */
  doc: Subject
  onError: (message: string) => void
  /** What the messages of the chat so far point at. */
  parts?: () => Passage[]
  /** The files and MCP servers that it can name. */
  named?: () => ContextFiles | undefined
}

/** Something in the text that is drawn on its own, such as a formula or a chart. */
interface Part extends Omit<Slot, 'draw'> {
  /** The element with its tools. It stays while the text around it grows. */
  root: HTMLElement
  draw: (ctx: Context) => Promise<void> | void
  /** Its Markdown, for when it can't be drawn. */
  source: string
  /** Drawn again when other notes change. */
  isView?: boolean
  ends: AbortController
  lookups: Lookups
}

/** Happens at a part of an answer that was drawn. It can be higher now. */
export const drawnEvent = 'folio-drawn'

const web = /^https?:\/\//i

/** The element of a link. connectFiles() finds the file. */
function link(target: string, wiki: boolean) {
  const link = document.createElement('a')
  if (!wiki && /^[a-z][a-z\d+.-]*:/i.test(target) && !/^(?:https?:\/\/|mailto:)/i.test(target)) return link
  link.setAttribute('href', target)
  if (!wiki && /^(?:https?:\/\/|mailto:)/i.test(target)) {
    link.target = '_blank'
    link.rel = 'noreferrer noopener'
  } else if (wiki || !(chatAt(target) || /^\/n\/[^/]+/.test(target))) {
    link.dataset.note = target
    if (wiki) link.dataset.wiki = ''
  }
  return link
}

/** What stands for a picture or a file that doesn't show. */
const nameOf = (node: Element) => node.getAttribute('alt') || (node.getAttribute('src') ?? '')

function box(className: string, content: HTMLElement) {
  const root = document.createElement('span')
  root.className = `fr-widget ${className}`
  content.replaceWith(root)
  root.append(content)
  return root
}

/**
 * An answer on the page, with all that a note can show, but nothing to edit. While more of it
 * comes, what is there stays: a chart is drawn once, and text stays selected.
 */
export class DrawnAnswer {
  private parts = new Set<Part>()
  private readonly ids = new Map<string, string>()
  private readonly others = new OtherNotes()
  private around!: Around
  // The one that was on the page up to this moment.
  private static left?: DrawnAnswer

  private constructor(private host: HTMLElement) {}

  /** Draws in an element. An answer that is finished in this moment moves into it as it is. */
  static in(host: HTMLElement) {
    const drawn = DrawnAnswer.left ?? new DrawnAnswer(host)
    DrawnAnswer.left = undefined
    if (drawn.host !== host) host.replaceChildren(...drawn.host.childNodes)
    drawn.host = host
    return drawn
  }

  /** Ends, unless the finished answer takes its place on the page right now. */
  leave() {
    DrawnAnswer.left = this
    queueMicrotask(() => {
      if (DrawnAnswer.left !== this) return
      DrawnAnswer.left = undefined
      this.stop()
    })
  }

  stop() {
    for (const { ends } of this.parts) ends.abort()
    this.parts.clear()
  }

  /** Draws again what looks different in this theme, or with the files as they are now. */
  follow(around: Around) {
    const before = this.around as Around | undefined
    this.around = around
    const { entries } = around
    const dark = before?.dark !== around.dark
    for (const part of this.parts) {
      const { kind, isView, lookups } = part
      if (isView) {
        if (before?.entries !== entries) void this.draw(part)
        continue
      }
      const old =
        kind === 'embed'
          ? (dark && lookups.notes) || !(lookups.followedTo(entries) || lookups.current(entries))
          : dark && kind === 'mermaid'
      if (!old) continue
      // The drawing before can still be on its way.
      part.ends.abort()
      Object.assign(part, { ends: new AbortController(), lookups: new Lookups(true) })
      void this.draw(part)
    }
  }

  /** Shows the text, or what there is of it while it is `growing`. */
  show(text: string, growing = false) {
    const next = document.createElement('div')
    let parts: Part[] = []
    try {
      const ctx = this.context(new AbortController().signal, new Lookups(true))
      const slots = place(next, answerHTML(text, growing), ctx, true)
      parts = this.partsOf(slots, growing)
      this.finish(next)
    } catch {
      next.replaceChildren(text)
      parts = []
    }
    growTo(this.host, next)
    for (const part of this.parts)
      if (!this.host.contains(part.root)) {
        part.ends.abort()
        this.parts.delete(part)
      }
    for (const part of parts)
      if (this.host.contains(part.root)) {
        this.parts.add(part)
        void this.draw(part)
      }
  }

  private context(signal: AbortSignal, lookups: Lookups): Context {
    return {
      props: { ...this.around, doc: this.nowhere() },
      path: this.around.doc.path,
      lookups,
      signal,
      trail: [],
      remaining: { notes: 12, media: 24, formulas: 64 },
      whole: true,
      runs: true,
      link,
      others: this.others,
      code: (host, info, code) => this.block(host, info, code, signal),
    }
  }

  // The same content has the same ID, so that growTo() leaves it alone.
  private keep(root: HTMLElement, content: string) {
    let id = this.ids.get(content)
    if (!id) this.ids.set(content, (id = String(this.ids.size + 1)))
    root.dataset.block = id
  }

  // Puts each slot in a box as the editor does, with the class that has its styles.
  private partsOf(slots: Slot[], growing: boolean) {
    const contents = new Map<HTMLElement, string>()
    const parts: Part[] = []
    for (const slot of slots) {
      const { element, kind, node } = slot
      const part: Part = {
        ...slot,
        root: element,
        source: node.textContent,
        ends: new AbortController(),
        lookups: new Lookups(true),
      }
      if (growing && kind === 'embed') {
        element.replaceWith(nameOf(node))
        continue
      }
      if (kind === 'code') {
        const info = node.getAttribute('data-fence')!
        const block = readBlock(info, part.source)
        const isPage = block?.kind === 'page' || block?.kind === 'frame'
        if (info === making || (growing && isPage)) {
          const line = document.createElement('p')
          line.className = 'ai-making'
          line.textContent = `Making a ${isPage ? 'page' : part.source}…`
          element.replaceWith(line)
          continue
        }
        if (block) {
          part.source = block.source
          part.isView = block.kind === 'view'
          element.className = 'fr-body'
          part.root = box(blockClasses[block.kind], element)
        } else this.code(part, info)
      } else if (kind === 'inlineMath') element.className = 'fr-widget fr-inlineMath'
      else if (kind === 'embed') {
        // A row of pictures is one block.
        const outer = element.closest<HTMLElement>('.fr-reel')
        const target = (node.getAttribute('src')?.trim() ?? '').split(/[?#]/, 1)[0]
        const inlineAudio = !outer && audioPath.test(target) && isInlineSlot(element)
        part.root =
          element.closest<HTMLElement>('.fr-widget') ??
          (outer
            ? box('fr-gallery', outer)
            : box(inlineAudio ? 'fr-embed fr-inlineAudio' : 'fr-embed', element))
      } else part.root = box(`fr-${kind}`, element)
      contents.set(part.root, `${contents.get(part.root) ?? ''}${kind} ${node.outerHTML}`)
      parts.push(part)
    }
    for (const [root, content] of contents) this.keep(root, content)
    return parts
  }

  // A block of code. Its text shows at once, and the colors once its language has loaded.
  private code(part: Part, info: string) {
    const { element, source } = part
    const block = colored(source)
    const copy = copyButton(
      'code',
      () => source,
      (message) => this.around.onError(message),
    )
    block.prepend(blockTools('code', { primary: [copy] }))
    element.replaceWith(block)
    part.root = part.element = block
    part.draw = async () => {
      const code = (await coloredBlock(source, info)).querySelector('code')!
      block.querySelector('code')!.replaceWith(code)
    }
  }

  private finish(content: HTMLElement) {
    labelParts(content, this.around.parts?.() ?? [])
    labelChats(content)
    const named = this.around.named?.()
    if (named) labelNames(content, named)
    for (const tag of content.querySelectorAll<HTMLElement>('button.folio-tag'))
      this.keep(tag, `tag ${tag.textContent}`)
    for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (link.title) labelSource(link)
      if (link.dataset.note) link.removeAttribute('href')
    }
  }

  private async block(host: HTMLElement, info: string, code: string, signal: AbortSignal) {
    // A view leaves out the note that it is in, and this one is in none.
    const { entries, read, assetURL, onLink, onError } = this.around
    const props = { doc: this.nowhere(), entries, read, assetURL, onLink, onError }
    return drawBlock(host, readBlock(info, code)!, props, signal, this.others)
  }

  private async draw(part: Part) {
    const { root, element, kind, node, source, ends, lookups } = part
    const { signal } = ends
    try {
      if (kind === 'embed' && !this.canEmbed(part)) {
        element.className = 'ai-gone'
        element.textContent = nameOf(node)
      } else {
        if (kind === 'embed') element.className = 'fr-embed'
        const ctx = this.context(signal, lookups)
        // A canvas shows the button that fits it only where it can put its tools.
        ctx.showTools = (subject, ...buttons) => showTools(element, undefined, subject, buttons)
        await part.draw(ctx)
      }
    } catch {
      if (signal.aborted) return
      // Nobody can correct it here. The reader still sees what it is about.
      if (kind === 'code' || kind === 'mermaid') element.replaceChildren(colored(source))
      else {
        const text = document.createElement('code')
        text.textContent = source || nameOf(node)
        element.replaceChildren(text)
      }
    }
    lookups.complete = true
    if (!signal.aborted) root.dispatchEvent(new Event(drawnEvent, { bubbles: true }))
  }

  private nowhere = () => ({ id: '', path: this.around.doc.path, text: '' })

  /** Whether there is such a file, or a picture on another site that needs no name and password. */
  private canEmbed({ node, lookups }: Part) {
    const target = node.getAttribute('src')?.trim() ?? ''
    if (web.test(target)) {
      const url = URL.parse(target)
      // An answer must not be able to call Folio itself.
      return !!url && url.origin !== location.origin && !url.username && !url.password
    }
    const { doc, entries } = this.around
    return lookups.find(target, node.hasAttribute('data-wiki'), doc.path, entries).length === 1
  }
}
