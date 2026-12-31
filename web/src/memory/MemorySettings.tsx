import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Trash2 } from 'lucide-react'
import type { Memory, Personal, PersonalChange } from '../api'
import { telling } from '../lib/errors'
import { takeFocus } from '../ui/takeFocus'
import { day } from '../vault/dates'
import { forgetLine, saveLine } from './lines'
import { MemoryField, MemoryInputs, type MemoryLine } from './MemoryField'
import './memory.css'

/** What the assistant remembers, to look through and change. */
export function MemorySettings({
  personal: { remember, memories },
  change,
  setMemories,
}: {
  personal: Personal
  change: (part: PersonalChange) => Promise<void>
  setMemories: (next: (lines: Memory[]) => Memory[]) => void
}) {
  const [fresh, setFresh] = useState<MemoryLine>({ text: '' })
  const [editing, setEditing] = useState<string>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const remembers = useRef<HTMLInputElement>(null)
  const latest = useRef(fresh)
  latest.current = fresh

  function run(task: () => Promise<void>) {
    setError('')
    return telling(task(), setError)
  }
  // A line that was changed keeps its place.
  const save = (id: string, next: MemoryLine) =>
    run(async () => {
      const line = await saveLine(id, next)
      setMemories((lines) =>
        lines.some((other) => other.id === id)
          ? lines.map((other) => (other.id === id ? line : other))
          : [...lines, line],
      )
    })
  const add = async () => {
    const { text, details } = fresh
    if (!text.trim() || busy) return
    setBusy(true)
    await save(crypto.randomUUID(), { text: text.trim(), details }).then(
      () => {
        // The next one can be in the field already.
        if (latest.current !== fresh) return
        // The details and the button go. The next one starts in the first line.
        if (form.current?.contains(document.activeElement)) form.current.querySelector('input')!.focus()
        setFresh({ text: '' })
      },
      () => {},
    )
    setBusy(false)
  }
  const remove = ({ id, ...line }: Memory) =>
    run(async () => {
      await forgetLine(id, line, () => save(id, line))
      const index = memories.toReversed().findIndex((line) => line.id === id)
      flushSync(() => setMemories((lines) => lines.filter((line) => line.id !== id)))
      if (document.activeElement !== document.body) return
      // The button that had the focus is gone, so the one that took its place gets it.
      const others = list.current?.querySelectorAll<HTMLElement>('button.icon') ?? []
      takeFocus(others[Math.min(index, others.length - 1)] ?? remembers.current)
    }).catch(() => {})

  return (
    <>
      <label data-setting-id="ai-memory">
        Remember things from chats
        <input
          ref={remembers}
          type="checkbox"
          role="switch"
          checked={remember}
          onChange={(event) => void run(() => change({ remember: event.target.checked })).catch(() => {})}
        />
      </label>
      <small>
        {remember
          ? 'The assistant notes what helps in other chats, and says so under its answer.'
          : 'The assistant saves nothing new. It still uses what is listed here.'}
      </small>
      <form
        ref={form}
        className="memory-add"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <div className="field memory-field">
          <MemoryInputs
            value={fresh}
            change={setFresh}
            save={() => void add()}
            label="Add something to remember"
            brief={!fresh.text.trim() && !fresh.details}
          />
        </div>
        {fresh.text.trim() && (
          <button className="primary" title="Add (Enter)" disabled={busy}>
            Add
          </button>
        )}
      </form>
      {error && <small role="alert">{error}</small>}
      {memories.length > 0 && (
        <ul ref={list} className="memory-list" aria-label="What the assistant remembers">
          {memories.toReversed().map((line) => (
            <li key={line.id}>
              {editing === line.id ? (
                <MemoryField
                  line={line}
                  save={(next) => save(line.id, next)}
                  close={(focused) => {
                    flushSync(() => setEditing(undefined))
                    if (focused) list.current?.querySelector<HTMLElement>(`[data-line="${line.id}"]`)?.focus()
                  }}
                />
              ) : (
                <button
                  className="memory-text"
                  data-line={line.id}
                  dir="auto"
                  onClick={() => setEditing(line.id)}
                >
                  {line.text}
                  {line.details && <small>{line.details}</small>}
                </button>
              )}
              <time dateTime={line.at}>{day(line.at)}</time>
              <button
                className="icon"
                aria-label={`Forget “${line.text}”`}
                title="Forget"
                onClick={() => void remove(line)}
              >
                <Trash2 size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
