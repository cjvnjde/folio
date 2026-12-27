import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Brain, Pencil, Trash2 } from 'lucide-react'
import type { Remembered } from '../api'
import { telling } from '../lib/errors'
import { MemoryField } from './MemoryField'
import { forgetLine, saveLine, useLine } from './lines'
import './memory.css'

function Saved({ line, onError }: { line: Remembered; onError: (message: string) => void }) {
  const now = useLine(line)
  const { text, details } = now
  const [editing, setEditing] = useState(false)
  const change = useRef<HTMLButtonElement>(null)
  if (!text) return null
  return (
    <li>
      <Brain size={14} />
      {editing ? (
        <MemoryField
          line={now}
          save={(next) => telling(saveLine(line.id, next), onError)}
          close={(focused) => {
            flushSync(() => setEditing(false))
            if (focused) change.current?.focus()
          }}
        />
      ) : (
        <>
          <span dir="auto">
            Remembered: {text}
            {details && <small>{details}</small>}
          </span>
          <button
            ref={change}
            aria-label={`Change “${text}”`}
            title="Change"
            onClick={() => setEditing(true)}
          >
            <Pencil size={13} />
          </button>
          <button
            aria-label={`Forget “${text}”`}
            title="Forget"
            onClick={() => void telling(forgetLine(line.id, now), onError).catch(() => {})}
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
