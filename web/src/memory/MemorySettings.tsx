import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import type { Memory, Personal, PersonalChange } from '../api'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'
import { day } from '../vault/dates'
import { removeLine, saveLine } from './lines'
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

  async function run(task: () => Promise<void>) {
    setError('')
    try {
      await task()
    } catch (failure) {
      setError(errorMessage(failure))
      throw failure
    }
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
      () => setFresh({ text: '' }),
      () => {},
    )
    setBusy(false)
  }
  const remove = ({ id, ...line }: Memory) =>
    run(async () => {
      await removeLine(id)
      setMemories((lines) => lines.filter((line) => line.id !== id))
      notify('Forgotten', () => {
        save(id, line).catch((failure: unknown) => notify(errorMessage(failure)))
      })
    }).catch(() => {})

  return (
    <>
      <label>
        Remember things from chats
        <input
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
        className="memory-add"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <div className="memory-field">
          <MemoryInputs
            value={fresh}
            change={setFresh}
            label="Add something to remember"
            brief={!fresh.text.trim() && !fresh.details}
          />
        </div>
        {fresh.text.trim() && (
          <button className="primary" disabled={busy}>
            Add
          </button>
        )}
      </form>
      {error && <small role="alert">{error}</small>}
      {memories.length > 0 && (
        <ul className="memory-list" aria-label="What the assistant remembers">
          {memories.toReversed().map((line) => (
            <li key={line.id}>
              {editing === line.id ? (
                <MemoryField
                  line={line}
                  save={(next) => save(line.id, next)}
                  close={() => setEditing(undefined)}
                />
              ) : (
                <button className="memory-text" dir="auto" onClick={() => setEditing(line.id)}>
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
