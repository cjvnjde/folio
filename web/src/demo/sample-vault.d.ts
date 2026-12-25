// vite.demo.ts makes this module out of scripts/screenshots/vault.mjs.
declare module 'virtual:sample-vault' {
  /** The Markdown of each note by its path. */
  export const notes: Record<string, string>
  /** Those that were edited last, the newest first. */
  export const recent: string[]
  /** What the owner added to the dictionary of the spell check. */
  export const words: string[]
  export const files: ({ path: string } & ({ text: string } | { url: string; hash: string; size: number }))[]
  /** The changes of one note, from the first to the last. */
  export const history: {
    kind: 'create' | 'edit' | 'restore'
    path?: string
    fileKind?: 'note'
    text: string
    restoreRevision?: number
    /** The days since then, the hour and the minute. */
    at: [number, number, number]
  }[]
}
