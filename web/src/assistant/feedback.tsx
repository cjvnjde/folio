import { useLayoutEffect, useRef, useState, type TextareaHTMLAttributes } from 'react'
import { Check, FilePlus2, Square, Undo2, X } from 'lucide-react'
import type { AssistantProps, Document, Message } from '../types'
import { errorMessage, type Book, type Page } from './book'
import type { Change } from './changes'

export interface Surface {
  book: Book
  page: Page
  doc: Document
  options: AssistantProps
}

export function TextInput({
  send,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { send: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const input = ref.current!
    const size = () => {
      input.style.height = 'auto'
      input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`
    }
    size()
    let width = input.clientWidth
    const observer = new ResizeObserver(() => {
      if (width !== input.clientWidth) {
        width = input.clientWidth
        size()
      }
    })
    observer.observe(input)
    return () => observer.disconnect()
  }, [props.value])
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

export function Activity({ pending }: { pending: NonNullable<Page['pending']> }) {
  return (
    <div className="ai-activity">
      <div className="row">
        <span role="status">{pending.progress || 'Working…'}</span>
        {pending.threadId && (
          <button className="row" onClick={() => pending.controller.abort()}>
            <Square size={11} fill="currentColor" /> Stop
          </button>
        )}
      </div>
      {pending.reply && <div className="ai-prose">{pending.reply}</div>}
    </div>
  )
}

function FromAnswer({ text, doc, options }: { text: string; doc: Document; options: AssistantProps }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [folder, setFolder] = useState(doc.path.slice(0, Math.max(0, doc.path.lastIndexOf('/'))))
  const [name, setName] = useState('')
  const { vault, onOpen, onError } = options
  if (!open)
    return (
      <button className="ai-answer-action row" onClick={() => setOpen(true)}>
        <FilePlus2 size={13} /> Create note from answer
      </button>
    )
  return (
    <form
      className="ai-create"
      onSubmit={async (event) => {
        event.preventDefault()
        const file = name.trim().replace(/\.md$/i, '')
        if (!file || /[/\\]/.test(file)) return onError('Choose a valid note name.')
        setBusy(true)
        try {
          const note = await vault.create(`${folder ? `${folder}/` : ''}${file}.md`, 'note', text)
          setOpen(false)
          onOpen(note.id)
        } catch (error) {
          onError(errorMessage(error))
        } finally {
          setBusy(false)
        }
      }}
    >
      <select
        aria-label="Destination folder"
        value={folder}
        onChange={(event) => setFolder(event.target.value)}
      >
        <option value="">Vault root</option>
        {vault.entries
          .filter((e) => !e.deleted && e.kind === 'folder')
          .map((e) => (
            <option value={e.path} key={e.id}>
              {e.path}
            </option>
          ))}
      </select>
      <input
        autoFocus
        required
        aria-label="Note name"
        placeholder="Note name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="row">
        <button className="primary" disabled={busy}>
          Create
        </button>
        <button type="button" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  )
}

export function Messages({
  items,
  doc,
  options,
}: {
  items: Message[]
  doc: Document
  options: AssistantProps
}) {
  return items.map((item) => (
    <article className="ai-message" key={item.id}>
      <div className="row">
        <strong>
          {item.author === 'ai' ? 'Assistant' : item.author === 'user' ? 'You' : item.author}
        </strong>
        <time dateTime={item.at} title={new Date(item.at).toLocaleString()}>
          {new Date(item.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}
        </time>
      </div>
      <div className="ai-prose" dir="auto">
        {item.text}
      </div>
      {item.author === 'ai' && <FromAnswer text={item.text} doc={doc} options={options} />}
    </article>
  ))
}

const label = {
  proposed: 'Review proposed changes',
  applied: 'Changes applied',
  undone: 'Changes undone',
  stale: 'The target changed. Nothing was applied.',
  restoration: 'The text changed again. Review this restoration instead.',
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
  const patches = state === 'restoration' ? change.inverse! : change.patches
  const applied = state === 'applied'
  return (
    <section className="ai-changes" aria-label="Assistant changes">
      <div className="row">
        <strong role="status">{label[state]}</strong>
        {applied && (
          <button className="row" onClick={() => book.apply(id, target)}>
            <Undo2 size={14} /> Undo
          </button>
        )}
        {state !== 'applied' && (
          <button
            className="icon"
            title="Dismiss changes"
            aria-label="Dismiss changes"
            onClick={() => book.change(id, target)}
          >
            <X size={14} />
          </button>
        )}
      </div>
      <details key={state} open={!applied && state !== 'undone'}>
        <summary>
          {state === 'restoration' ? 'Proposed restoration' : 'Show changes'} ({patches.length})
        </summary>
        {patches.map((patch, index) => (
          <div className="ai-diff" key={index}>
            <del>{patch.quote || '(empty)'}</del>
            <ins>{patch.replacement || '(empty)'}</ins>
          </div>
        ))}
      </details>
      {state === 'proposed' && (
        <button className="primary row" onClick={() => book.apply(id, target)}>
          <Check size={15} /> Apply changes
        </button>
      )}
      {state === 'stale' && <button onClick={recalculate}>Recalculate with current text…</button>}
      {state === 'restoration' && (
        <p>
          Copy the suggested text above or restore the original passage in the editor, then try undo
          again. Your edits are untouched.
        </p>
      )}
      {state === 'restoration' && <button onClick={() => book.apply(id, target)}>Try undo again</button>}
    </section>
  )
}
