import type { Entry } from '../api'

// A copy of the vault from an older version of Folio has no dates until the next sync.
const time = (date?: string) => Date.parse(date ?? '') || 0

/** When somebody last changed the content of a file, in milliseconds, or 0 if nobody knows. */
export const editTime = (entry: Entry) => time(entry.editedAt)
/** When an entry went to the trash. */
export const deletionTime = (entry: Entry) => time(entry.deletedAt)

/** Puts the last one first. */
export const newestFirst = (a: Entry, b: Entry) => editTime(b) - editTime(a)
