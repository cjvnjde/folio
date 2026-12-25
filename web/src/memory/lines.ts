import { useSyncExternalStore } from 'react'
import { deleteMemory, putMemory, type Remembered } from '../api'

// What became of lines of memory since this page loaded them: their new text, or
// nothing for one that is gone. So the settings and every chat show the same.
const changed = new Map<string, string>()
const watchers = new Set<() => void>()

function note(id: string, text: string) {
  changed.set(id, text)
  for (const tell of watchers) tell()
}

function watch(tell: () => void) {
  watchers.add(tell)
  return () => watchers.delete(tell)
}

/** Adds a line, or changes it. */
export async function saveLine(id: string, text: string) {
  const line = await putMemory(id, text)
  note(id, line.text)
  return line
}

export async function removeLine(id: string) {
  await deleteMemory(id)
  note(id, '')
}

/** Notes what an answer saved and forgot. */
export function noteRemembered(lines: Remembered[] = []) {
  for (const { id, text, forgotten } of lines) note(id, forgotten ? '' : text)
}

/** The text of a line now, or nothing when it is gone. */
export function useLine({ id, text }: { id: string; text: string }) {
  return useSyncExternalStore(watch, () => changed.get(id) ?? text)
}
