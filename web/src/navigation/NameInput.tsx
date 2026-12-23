import { useLayoutEffect, useRef, useState } from 'react'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import { join } from '../vault/paths'
import { label } from '../vault/titles'
import { filename, pathError, type Tree } from './tree'

/** The name of an entry, or of a new folder, while it is typed in its row. */
export function NameInput({
  entry,
  parent,
  tree,
  finish,
  save,
}: {
  entry?: Entry
  parent: string
  tree: Tree
  finish: (focus: boolean) => void
  save: (path: string, focus: boolean) => Promise<void>
}) {
  const input = useRef<HTMLInputElement>(null)
  const cancelled = useRef(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => {
    input.current!.focus()
    input.current!.select()
    input.current!.scrollIntoView({ block: 'nearest' })
  }, [])
  async function submit(focus: boolean) {
    if (busy) return
    const name = filename(input.current!.value, entry?.kind ?? 'folder', entry?.path)
    if (!focus && !name) return finish(false)
    const problem = pathError(tree, parent, name, entry)
    if (problem) {
      setError(problem)
      return
    }
    const path = join(parent, name)
    try {
      if (entry?.path !== path) {
        setBusy(true)
        await save(path, focus)
      }
      finish(focus)
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }
  return (
    <div
      className="fn-rename"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || busy) return
        if (event.key === 'Enter') {
          event.preventDefault()
          void submit(true)
        } else if (event.key === 'Escape') {
          event.preventDefault()
          // Restoring focus can synchronously blur the input before it unmounts.
          cancelled.current = true
          finish(true)
        }
      }}
    >
      <input
        ref={input}
        aria-label={entry ? 'Rename' : 'New folder name'}
        readOnly={busy}
        autoComplete="off"
        defaultValue={entry ? label(entry) : 'Untitled'}
        onBlur={() => {
          if (busy || cancelled.current) return
          if (entry) finish(false)
          else void submit(false)
        }}
        onChange={() => setError('')}
      />
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
