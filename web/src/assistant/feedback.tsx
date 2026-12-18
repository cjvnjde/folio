import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
} from 'react'
import { Menu } from '@base-ui/react/menu'
import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { ArrowUp, Check, Copy, FilePlus2, Square, Undo2, X } from 'lucide-react'
import { resolve } from '../editor/embeds'
import { availableName } from '../sync/model'
import type { AssistantProps, Document, Message } from '../types'
import { errorMessage, type Book, type Page } from './book'
import type { Change } from './changes'

export interface Surface {
  book: Book
  page: Page
  doc: Document
  options: AssistantProps
}

export function Popup({
  label,
  trigger,
  children,
  align = 'end',
  onOpenChange,
  finalFocus,
}: {
  label: string
  trigger: ReactNode
  children: ReactNode
  align?: 'start' | 'end'
  onOpenChange?: (open: boolean) => void
  finalFocus?: RefObject<HTMLElement | null> | boolean
}) {
  return (
    <Menu.Root modal={false} onOpenChange={onOpenChange}>
      <Menu.Trigger className="ai-menu-trigger" aria-label={label} title={label}>
        {trigger}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="ai-menu-anchor" align={align} sideOffset={5}>
          <Menu.Popup finalFocus={finalFocus} className="ai-menu">
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}

export function TextInput({
  send,
  inputRef,
  expandable,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  send: () => void
  inputRef?: RefObject<HTMLTextAreaElement | null>
  expandable?: boolean
}) {
  const local = useRef<HTMLTextAreaElement>(null)
  const ref = inputRef ?? local
  const width = useRef(0)
  const size = useCallback(() => {
    const input = ref.current!
    const parent = input.parentElement!
    // Measure the inline width even when expanded, so wrapping cannot oscillate.
    if (expandable) parent.classList.remove('is-multiline')
    input.style.height = 'auto'
    if (expandable && input.scrollHeight > input.clientHeight + 1)
      parent.classList.add('is-multiline')
    input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`
    width.current = input.clientWidth
  }, [expandable, ref])
  useLayoutEffect(size, [props.value, size])
  useLayoutEffect(() => {
    const input = ref.current!
    const observer = new ResizeObserver(() => {
      if (width.current !== input.clientWidth) size()
    })
    observer.observe(input)
    return () => observer.disconnect()
  }, [size, ref])
  return (
    <textarea
      {...props}
      ref={ref}
      rows={1}
      onKeyDown={(event) => {
        props.onKeyDown?.(event)
        if (
          !event.defaultPrevented &&
          event.key === 'Enter' &&
          !event.shiftKey &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229
        ) {
          event.preventDefault()
          send()
        }
      }}
    />
  )
}

export function Send({
  pending,
  label,
  disabled,
  send,
}: {
  pending?: Page['pending']
  label: string
  disabled: boolean
  send: () => void
}) {
  return (
    <button
      className="ai-send"
      aria-label={pending ? 'Stop' : label}
      title={pending ? 'Stop' : label}
      disabled={!pending && disabled}
      onClick={pending ? () => pending.controller.abort() : send}
    >
      {pending ? <Square fill="currentColor" size={12} /> : <ArrowUp size={19} />}
    </button>
  )
}

export function Activity() {
  return <span className="ai-activity" role="status">Thinking</span>
}

function FromAnswer({ text, doc, options }: { text: string; doc: Document; options: AssistantProps }) {
  const [busy, setBusy] = useState(false)
  const { vault, onCreated, onError } = options
  return (
    <button
      title="Create note from answer"
      aria-label="Create note from answer"
      disabled={busy}
      onClick={async () => {
        setBusy(true)
        try {
          const folder = doc.path.slice(0, Math.max(0, doc.path.lastIndexOf('/')))
          const path = availableName(vault.entries, folder, 'Untitled.md')
          onCreated(await vault.create(path, 'note', text))
        } catch (error) {
          onError(errorMessage(error))
        } finally {
          setBusy(false)
        }
      }}
    >
      <FilePlus2 size={16} />
    </button>
  )
}

const markdown = new Marked({ gfm: true, renderer: { html: () => '' } })

function Markdown({ text, doc, options }: { text: string; doc: Document; options: AssistantProps }) {
  const ref = useRef<HTMLDivElement>(null)
  const { entries, assetURL } = options.vault
  useLayoutEffect(() => {
    const content = DOMPurify.sanitize(markdown.parse(text, { async: false }), {
      RETURN_DOM_FRAGMENT: true,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      ALLOWED_TAGS: [
        'a', 'p', 'em', 'strong', 'del', 'blockquote', 'hr', 'br', 'img', 'ul', 'ol', 'li',
        'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr',
        'th', 'td', 'input',
      ],
      ALLOWED_ATTR: ['href', 'alt', 'src', 'title', 'start', 'type', 'disabled', 'checked'],
    })
    if (!content) {
      ref.current!.textContent = text
      return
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
      const copy = document.createElement('button')
      copy.className = 'ai-copy-code'
      copy.textContent = 'Copy code'
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(pre.querySelector('code')!.textContent)
          copy.textContent = 'Copied'
        } catch (error) {
          options.onError(errorMessage(error))
        }
      }
      pre.prepend(copy)
    }
    ref.current!.replaceChildren(content)
  }, [text])
  useLayoutEffect(() => {
    const host = ref.current!
    for (const link of host.querySelectorAll<HTMLAnchorElement>('a[data-note]')) {
      const [entry] = resolve(link.dataset.note!, false, doc.path, entries)
      if (entry) link.href = `/n/${encodeURIComponent(entry.id)}`
      else link.removeAttribute('href')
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
      void assetURL(entry.id).then((url) => {
        if (image.isConnected && image.dataset.version === version) image.src = url
      }, () => {
        if (image.dataset.version === version) {
          image.removeAttribute('src')
          delete image.dataset.version
        }
      })
    }
  }, [text, doc.path, entries, assetURL])
  return <div className="ai-markdown" ref={ref} dir="auto" />
}

export function Messages({ items, doc, options, comment = false }: {
  items: Message[]
  doc: Document
  options: AssistantProps
  comment?: boolean
}) {
  const [copied, setCopied] = useState('')
  return items.map((item) => (
    <div className={`ai-message ${item.author === 'ai' ? 'ai-answer' : 'ai-user'}`} key={item.id}>
      {item.author === 'ai' ? (
        <>
          <Markdown text={item.text} doc={doc} options={options} />
          <div className="ai-answer-actions">
            <button
              title="Copy response"
              aria-label={copied === item.id ? 'Copied' : 'Copy response'}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(item.text)
                  setCopied(item.id)
                } catch (error) {
                  options.onError(errorMessage(error))
                }
              }}
            >
              {copied === item.id ? <Check size={16} /> : <Copy size={16} />}
            </button>
            {!comment && <FromAnswer text={item.text} doc={doc} options={options} />}
          </div>
        </>
      ) : (
        <div className="ai-user-text" dir="auto">{item.text}</div>
      )}
    </div>
  ))
}

const label = {
  applied: 'Edited',
  undone: 'Undone',
  stale: 'The text changed. No edits applied.',
  restoration: 'Your latest edits prevent undo.',
}

export function Changes({
  book,
  id,
  target,
  change,
  recalculate,
}: {
  book: Book
  id: string
  target: string
  change: Change
  recalculate: () => void
}) {
  const { state } = change
  return (
    <section className="ai-changes row" aria-label="Assistant changes">
      <span role="status">{label[state]}</span>
      {(state === 'applied' || state === 'restoration') && (
        <button onClick={() => book.apply(id, target)}>
          <Undo2 size={14} /> {state === 'applied' ? 'Undo' : 'Retry undo'}
        </button>
      )}
      {state === 'stale' && <button onClick={recalculate}>Reuse request</button>}
      {state !== 'applied' && (
        <button title="Dismiss" aria-label="Dismiss" onClick={() => book.change(id, target)}>
          <X size={14} />
        </button>
      )}
    </section>
  )
}
