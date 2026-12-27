import { useSyncExternalStore } from 'react'
import { deleteMemory, putMemory, type Remembered } from '../api'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'
import type { MemoryLine } from './MemoryField'

// What became of lines of memory since this page loaded them: what they say now, or
// no text for one that is gone. So the settings and every chat show the same.
const changed = new Map<string, MemoryLine & { since: number }>()
const watchers = new Set<() => void>()

function note(id: string, line: MemoryLine, at?: number) {
  if (at !== undefined && at <= (changed.get(id)?.since ?? 0)) return
  changed.set(id, { ...line, since: at ?? Date.now() })
  for (const tell of watchers) tell()
}

function watch(tell: () => void) {
  watchers.add(tell)
  return () => watchers.delete(tell)
}

/** Adds a line, or changes it. */
export async function saveLine(id: string, { text, details = '' }: MemoryLine) {
  const line = await putMemory(id, { text, details })
  note(id, line)
  return line
}

/** Forgets a line, with a button that brings it back. */
export async function forgetLine(
  id: string,
  { text, details }: MemoryLine,
  restore: () => Promise<unknown> = () => saveLine(id, { text, details }),
) {
  await deleteMemory(id)
  note(id, { text: '' })
  notify('Forgotten', () => {
    restore().catch((error: unknown) => notify(errorMessage(error)))
  })
}

/**
 * Notes what an answer saved and forgot. In the history, a line is as it was when the
 * server was asked, but the answer forgot one when it was written. Neither changes
 * anything in what came later.
 */
export function noteRemembered(lines: Remembered[] = [], history?: { at: string; asked: number }) {
  for (const { id, text, details, forgotten } of lines)
    if (forgotten) note(id, { text: '' }, history && Date.parse(history.at))
    else note(id, { text, details }, history?.asked)
}

/** What a line says now. It has no text when it is gone. */
export function useLine(line: Remembered): MemoryLine {
  return useSyncExternalStore(watch, () => changed.get(line.id)) ?? line
}
