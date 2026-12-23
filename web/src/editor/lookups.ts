import type { Entry } from '../api'
import { sameContent } from '../sync/model'
import { resolve } from '../vault/links'

interface Lookup {
  target: string
  wiki: boolean
  path: string
  found: Entry[]
}

/** What a drawn block shows from the vault, to tell whether it would look the same now. */
export class Lookups {
  private made: Lookup[] = []
  // The last list of files in which everything was the same.
  private checked?: Entry[]
  // Until the block is drawn, nobody knows what it needs.
  complete = false

  find(target: string, wiki: boolean, path: string, entries: Entry[]) {
    const found = resolve(target, wiki, path, entries)
    this.made.push({ target, wiki, path, found })
    this.checked = undefined
    return found
  }
  /** Whether it shows a note, which can have diagrams in the colors of the page. */
  get notes() {
    return this.made.some(({ found }) => found.length === 1 && found[0].kind === 'note')
  }
  /** Whether every file is still the same. Other files may have changed. */
  current(entries: Entry[]) {
    if (!this.complete) return false
    if (this.checked === entries) return true
    const unchanged = this.made.every(({ target, wiki, path, found }) => {
      const now = resolve(target, wiki, path, entries)
      return now.length === found.length && now.every((entry, i) => same(entry, found[i]))
    })
    if (unchanged) this.checked = entries
    return unchanged
  }
}

const same = (a: Entry, b: Entry) =>
  a === b || (a.id === b.id && a.path === b.path && a.kind === b.kind && sameContent(a, b))
