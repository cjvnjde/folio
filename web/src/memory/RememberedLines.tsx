import { useState } from 'react'
import { Brain, Pencil, Trash2 } from 'lucide-react'
import type { Remembered } from '../api'
import { errorMessage } from '../lib/errors'
import { MemoryField } from './MemoryField'
import { forgetLine, saveLine, useLine } from './lines'
import './memory.css'

function Saved({ line, onError }: { line: Remembered; onError: (message: string) => void }) {
  const now = useLine(line)
  const { text, details } = now
  const [editing, setEditing] = useState(false)
  const change = (task: Promise<unknown>) =>
    task.then(
      () => {},
      (error) => {
        onError(errorMessage(error))
        throw error
      },
    )
  if (!text) return null
  return (
    <li>
      <Brain size={14} />
      {editing ? (
        <MemoryField
          line={now}
          save={(next) => change(saveLine(line.id, next))}
          close={() => setEditing(false)}
        />
      ) : (
        <>
          <span dir="auto">
            Remembered: {text}
            {details && <small>{details}</small>}
          </span>
          <button aria-label={`Change “${text}”`} title="Change" onClick={() => setEditing(true)}>
            <Pencil size={13} />
          </button>
          <button
            aria-label={`Forget “${text}”`}
            title="Forget"
            onClick={() => void change(forgetLine(line.id, now)).catch(() => {})}
          >
            <Trash2 size={13} />
          </button>
        </>
      )}
    </li>
  )
}

/** What an answer saved about the owner, to change it right there. */
export function RememberedLines({
  lines,
  onError,
}: {
  lines: Remembered[]
  onError: (message: string) => void
}) {
  return (
    <ul className="remembered">
      {lines.map((line) =>
        line.forgotten ? (
          <li key={line.id}>
            <Brain size={14} />
            <span dir="auto">Forgot: {line.text}</span>
          </li>
        ) : (
          <Saved key={line.id} line={line} onError={onError} />
        ),
      )}
    </ul>
  )
}
