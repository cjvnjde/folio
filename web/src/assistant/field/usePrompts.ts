import { useEffect, useMemo, useState } from 'react'
import type { Entry } from '../../api'
import type { Vault } from '../../sync/types'
import { descriptionOf } from '../../vault/descriptions'
import { savedPrompts } from '../../vault/prompts'

/** A saved prompt as the list shows it. */
export interface SavedPrompt {
  entry: Entry
  /** Empty until its note is read, or when it has none. */
  description: string
}

/** The saved prompts of the vault, while a list shows them. */
export function usePrompts({ entries, read }: Vault, listed: boolean): SavedPrompt[] {
  const notes = useMemo(() => (listed ? savedPrompts(entries) : []), [entries, listed])
  const [descriptions, setDescriptions] = useState<Record<string, string>>({})
  useEffect(() => {
    let current = true
    for (const { id } of notes) {
      read(id).then(
        ({ text }) => {
          if (!current) return
          const description = descriptionOf(text)
          setDescriptions((known) => (known[id] === description ? known : { ...known, [id]: description }))
        },
        // Choosing it tells what is wrong.
        () => {},
      )
    }
    return () => {
      current = false
    }
  }, [notes, read])
  return useMemo(
    () => notes.map((entry) => ({ entry, description: descriptions[entry.id] ?? '' })),
    [notes, descriptions],
  )
}
