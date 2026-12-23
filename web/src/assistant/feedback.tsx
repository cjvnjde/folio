import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import DOMPurify from 'dompurify'
import { Marked, Renderer, type Tokens } from 'marked'
import { ChevronRight } from 'lucide-react'
import { findPage } from '../vault/address'
import { resolve } from '../vault/links'
import { htmlPreview, iframePreview } from '../editor/htmlPreview'
import { attachments, contextFiles, mentions, passageMentions } from './context'
import { tagMarkup } from '../markdown/tags'
import type { ChatMessage, Document, Entry, Passage } from '../api'
import type { Vault } from '../sync/types'
import type { EditorHandle } from '../editor/types'
import type { SourceRange } from '../markdown/passages'
import type { AssistantProps } from './types'
import { blockTools, copyButton } from '../editor/blockTools'
import type { Book } from './book'
import type { PageState, Pending } from './pageState'
import { type Change } from './changes'
import { matches } from '../markdown/passages'

export interface Surface {
  book: Book
  page: PageState
  doc: Document
  options: AssistantProps
}

// Keep a passage marked in the note while an input elsewhere has the focus.
// The editor drops the mark when its text changes, so it is made again.
export function useHighlight(
  editor: RefObject<EditorHandle | null>,
  range: SourceRange | null,
  text: string,
) {
  useLayoutEffect(() => {
    const active = editor.current
    if (!active || !range) return
    active.highlightPassages([range])
    return () => active.highlightPassages([])
  }, [editor, range?.from, range?.to, range?.quote, text])
}

// Follow new text until the reader scrolls up. Re-enable following for a
// newly opened conversation or a new request, including inline discussions.
export function useFollowLog(
  log: RefObject<HTMLDivElement | null>,
  active: string | null,
  pending: Pending | undefined,
  messages: unknown,
) {
  const following = useRef(true)
  const request = useRef<AbortController | undefined>(undefined)
  useLayoutEffect(() => {
    const el = log.current
    if (active === null || !el) return
    following.current = true
    function track() {
      if (el) following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    }
    el.addEventListener('scroll', track, { passive: true })
    // The end stays in view when a keyboard or a swipe makes the panel shorter.
    const observer = new ResizeObserver(() => {
      if (following.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => {
      el.removeEventListener('scroll', track)
      observer.disconnect()
    }
  }, [active, log])
  useLayoutEffect(() => {
    if (pending && pending.controller !== request.current) following.current = true
    request.current = pending?.controller
    const el = log.current
    if (active !== null && el && following.current) el.scrollTop = el.scrollHeight
  }, [active, log, pending, messages])
}

// Partial replies are display-only. Never fetch images, follow links or
// instantiate an interactive preview while a tool call can still replace text.
const previewMarkdown = new Marked({
  gfm: true,
  renderer: {
    html() {
      return ''
    },
    image({ text }) {
      return literal(text)
    },
    link({ tokens }) {
      return this.parser.parseInline(tokens)
    },
  },
})
function StreamingAnswer({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const host = ref.current!
    try {
      const fragment = DOMPurify.sanitize(previewMarkdown.parse(text, { async: false }), {
        RETURN_DOM_FRAGMENT: true,
        ALLOWED_TAGS: [
          'p',
          'strong',
          'em',
          'del',
          'h1',
          'h2',
          'h3',
          'h4',
          'h5',
          'h6',
          'pre',
          'code',
          'ul',
          'ol',
          'li',
          'blockquote',
          'br',
          'hr',
          'table',
          'thead',
          'tbody',
          'tr',
          'th',
          'td',
        ],
        ALLOWED_ATTR: ['start'],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
      })
      host.replaceChildren(fragment ?? text)
    } catch {
      host.textContent = text
    }
  }, [text])
  return <div className="ai-stream ai-message ai-markdown" ref={ref} dir="auto" />
}

export function Activity({ pending }: { pending: Pending }) {
  if (pending.stream) return <StreamingAnswer text={pending.stream} />
  return (
    <span className="ai-activity" role="status">
      {pending.image ? 'Editing image…' : pending.progress || 'Thinking'}
    </span>
  )
}

// Where a link to a file of the vault leads, with the heading it points at.
function fileAddress(entry: Entry, target: string) {
  const heading = target.indexOf('#')
  return '/n/' + encodeURIComponent(entry.id) + (heading < 0 ? '' : target.slice(heading))
}

const markdown = new Marked({ gfm: true, extensions: [tagMarkup] })

class AnswerRenderer extends Renderer {
  readonly previews: HTMLIFrameElement[] = []

  // Only a numbered marker goes through the sanitizer, never active HTML.
  private embed(frame: HTMLIFrameElement) {
    return `<pre title="preview-${this.previews.push(frame) - 1}"></pre>`
  }

  code(token: Tokens.Code) {
    if (token.lang === 'html-embed') {
      const fence = /^ {0,3}(`{3,}|~{3,})/.exec(token.raw)?.[1]
      const close = /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.exec(token.raw)?.[1]
      if (fence && close?.startsWith(fence)) return this.embed(htmlPreview(token.text))
    }
    return super.code(token)
  }

  html(token: Tokens.HTML | Tokens.Tag) {
    const frame = token.block && iframePreview(token.raw)
    return frame ? this.embed(frame) : ''
  }
}

function Markdown({ text, doc, options }: { text: string; doc: Document; options: AssistantProps }) {
  const ref = useRef<HTMLDivElement>(null)
  const { entries, assetURL } = options.vault
  useLayoutEffect(() => {
    const renderer = new AnswerRenderer()
    const content = DOMPurify.sanitize(markdown.parse(text, { async: false, renderer }), {
      RETURN_DOM_FRAGMENT: true,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      ALLOWED_TAGS: [
        'a',
        'p',
        'em',
        'strong',
        'del',
        'blockquote',
        'hr',
        'br',
        'img',
        'ul',
        'ol',
        'li',
        'pre',
        'code',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'table',
        'thead',
        'tbody',
        'tr',
        'th',
        'td',
        'input',
      ],
      ALLOWED_ATTR: ['href', 'alt', 'src', 'title', 'start', 'type', 'disabled', 'checked', 'data-tag'],
    })
    if (!content) {
      ref.current!.textContent = text
      return
    }
    for (const link of content.querySelectorAll<HTMLAnchorElement>('a[data-tag]')) {
      const tag = document.createElement('button')
      tag.type = 'button'
      tag.className = 'folio-tag'
      tag.textContent = link.textContent
      tag.onclick = () => options.onTag(link.dataset.tag!)
      link.replaceWith(tag)
    }
    for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const href = link.getAttribute('href')!
      if (/^(https?:\/\/|mailto:)/i.test(href)) {
        link.target = '_blank'
        link.rel = 'noreferrer noopener'
      } else if (!/^\/n\/[^/]+/.test(href)) {
        link.removeAttribute('href')
        link.dataset.note = href
      }
    }
    for (const image of content.querySelectorAll('img')) {
      const src = image.getAttribute('src') ?? ''
      image.removeAttribute('src')
      image.loading = 'lazy'
      image.referrerPolicy = 'no-referrer'
      if (/^https?:\/\//i.test(src) && URL.canParse(src)) {
        const url = new URL(src)
        if (url.origin !== location.origin && !url.username && !url.password) image.src = url.href
      } else if (src) image.dataset.asset = src
    }
    for (const pre of content.querySelectorAll('pre')) {
      if (pre.title.startsWith('preview-')) {
        const frame = renderer.previews[Number(pre.title.slice(8))]
        if (frame) pre.replaceWith(frame)
        continue
      }
      const code = pre.querySelector('code')!
      pre.prepend(
        blockTools('code', { primary: copyButton('code', () => code.textContent, options.onError) }),
      )
    }
    ref.current!.replaceChildren(content)
  }, [text])
  useLayoutEffect(() => {
    const host = ref.current!
    for (const link of host.querySelectorAll<HTMLAnchorElement>('a[data-note], a[href^="/n/"]')) {
      let entry: Entry | undefined
      if (link.dataset.note) {
        const matches = resolve(link.dataset.note, false, doc.path, entries)
        if (matches.length === 1) {
          entry = matches[0]
          link.href = fileAddress(entry, link.dataset.note)
        } else link.removeAttribute('href')
      } else {
        entry = findPage(link.pathname.split('/')[2], entries)
      }
      if (entry?.kind === 'note' && !entry.deleted) link.dataset.preview = entry.path
      else delete link.dataset.preview
    }
    for (const image of host.querySelectorAll<HTMLImageElement>('img[data-asset]')) {
      const [entry] = resolve(image.dataset.asset!, false, doc.path, entries)
      if (entry?.kind !== 'asset') {
        image.removeAttribute('src')
        delete image.dataset.version
        continue
      }
      const version = `${entry.id}:${entry.hash}`
      if (image.dataset.version === version) continue
      image.dataset.version = version
      void assetURL(entry.id).then(
        (url) => {
          if (image.isConnected && image.dataset.version === version) image.src = url
        },
        () => {
          if (image.dataset.version === version) {
            image.removeAttribute('src')
            delete image.dataset.version
          }
        },
      )
    }
  }, [text, doc.path, entries, assetURL])
  return <div className="ai-markdown" ref={ref} dir="auto" />
}

// Prompt Markdown never uses the answer renderer: neither HTML examples nor
// remote image references should cause any work outside the conversation.
function literal(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const userMarkdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ raw }) {
      return raw === '<u>' || raw === '</u>' ? raw : literal(raw)
    },
    image({ raw }) {
      return literal(raw)
    },
  },
})

export function hasThumbnail(file: Entry) {
  return (
    file.kind === 'asset' && file.size <= 32 * 1024 ** 2 && /\.(png|webp|jpe?g|avif|gif)$/i.test(file.path)
  )
}

export function Thumbnail({ file, vault }: { file: Entry; vault: Vault }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const image = ref.current!
    let active = true
    void vault.assetURL(file.id).then(
      (url) => {
        if (active) image.src = url
      },
      () => {
        if (active) image.removeAttribute('src')
      },
    )
    return () => {
      active = false
    }
  }, [file.id, file.hash, vault.assetURL])
  return <img className="ai-thumbnail" loading="lazy" ref={ref} alt={file.path.split('/').at(-1)} />
}

function UserMessage({
  text,
  passages,
  options,
  doc,
  vault,
  index,
}: {
  text: string
  passages?: Passage[]
  options: AssistantProps
  doc: Document
  vault: Vault
  index?: ReturnType<typeof contextFiles>
}) {
  const { formatted, files } = useMemo(() => {
    const ranges = index ? mentions(text, index).ranges : []
    let formatted = text
    const refs = passageMentions(text, passages)
    for (const item of [...ranges, ...refs].sort((a, b) => b.from - a.from)) {
      const { from, to } = item
      if ('passage' in item) {
        formatted =
          formatted.slice(0, from) +
          `[${text.slice(from, to)}](#passage-${item.passage.id})` +
          formatted.slice(to)
        continue
      }
      const { entry } = item
      const label = entry.path
        .split('/')
        .at(-1)!
        .replace(/[\\[\]*_`~<>&|]/g, '\\$&')
      formatted =
        formatted.slice(0, from) + `[@${label}](/n/${encodeURIComponent(entry.id)})` + formatted.slice(to)
    }
    return { formatted, files: attachments(ranges).entries }
  }, [text, index, passages])
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const content = DOMPurify.sanitize(userMarkdown.parse(formatted, { async: false }), {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: [
        'a',
        'p',
        'em',
        'strong',
        'u',
        'del',
        'blockquote',
        'hr',
        'br',
        'pre',
        'code',
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'ul',
        'ol',
        'li',
        'table',
        'thead',
        'tbody',
        'tr',
        'th',
        'td',
      ],
      ALLOWED_ATTR: ['href', 'start'],
      ALLOW_DATA_ATTR: false,
    })
    if (!content) {
      ref.current!.textContent = text
      return
    }
    for (const link of content.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      const href = link.getAttribute('href')!
      const passage = passages?.find((p) => href === '#passage-' + p.id)
      if (passage) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'ai-passage'
        button.dataset.preview = passage.quote.slice(0, 500)
        button.textContent = link.textContent
        button.onclick = () => {
          const current = options.editor.current
          if (!current || !matches(current.getText(), passage))
            return options.onError('This passage has changed since the message was sent.')
          current.jump(passage.from, passage.to)
        }
        link.replaceWith(button)
        continue
      }
      const file = files.find(
        (f) =>
          href === '/n/' + encodeURIComponent(f.id) && link.textContent === '@' + f.path.split('/').at(-1),
      )
      if (file) {
        link.className = 'ai-mention'
        link.dataset.preview = file.path
        link.setAttribute('aria-label', file.path)
      }
      if (!/^(https?:\/\/|mailto:|\/n\/)/i.test(href)) {
        const [entry] = resolve(href, false, doc.path, vault.entries)
        if (entry) link.href = fileAddress(entry, href)
        else link.removeAttribute('href')
      }
      link.target = '_blank'
      link.rel = 'noreferrer noopener'
    }
    ref.current!.replaceChildren(content)
  }, [formatted, doc.path, vault.entries, passages, files, options.editor, options.onError])
  const pictures = files.filter(hasThumbnail)
  return (
    <>
      {!!pictures.length && (
        <div className="ai-sent-images">
          {pictures.map((file) => (
            <a
              key={file.id}
              href={`/n/${encodeURIComponent(file.id)}`}
              title={file.path}
              target="_blank"
              rel="noreferrer"
            >
              <Thumbnail file={file} vault={vault} />
            </a>
          ))}
        </div>
      )}
      <div className="ai-user-text ai-markdown" dir="auto" ref={ref} />
    </>
  )
}

export function Messages({
  items,
  doc,
  options,
  chat,
}: {
  chat?: boolean
  items: ChatMessage[]
  doc: Document
  options: AssistantProps
}) {
  const index = useMemo(
    () => (chat ? contextFiles(options.vault.entries, doc.id) : undefined),
    [chat, options.vault.entries, doc.id],
  )
  return items.map((item) => (
    <div className={`ai-message ${item.author === 'ai' ? 'ai-answer' : 'ai-user'}`} key={item.id}>
      {item.author === 'ai' ? (
        <Markdown text={item.text} doc={doc} options={options} />
      ) : (
        <UserMessage
          options={options}
          passages={item.passages}
          text={item.text}
          doc={doc}
          vault={options.vault}
          index={index}
        />
      )}
    </div>
  ))
}

export function Changes({ change, recalculate }: { change: Change; recalculate: () => void }) {
  if (!change.applied)
    return (
      <section className="ai-changes row" aria-label="Assistant changes">
        <span role="status">The text changed. No edits applied.</span>
        <button onClick={recalculate}>Reuse request</button>
      </section>
    )
  if (!change.edits?.length) return <div className="ai-changes">Layout updated</div>
  return (
    <details className="ai-changes">
      <summary>
        Edited <ChevronRight size={13} />
      </summary>
      <div className="ai-diff" aria-label="Markdown changes">
        {change.edits?.map(({ quote, replacement }, index) => (
          <div key={index}>
            {quote && <del>{quote}</del>}
            {replacement && <ins>{replacement}</ins>}
          </div>
        ))}
      </div>
    </details>
  )
}
