import type { Entry } from '../../api'
import { sameContent } from '../../sync/model'
import { resolve } from '../../vault/links'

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
  private readonly followed = new Map<string, Set<(entries: Entry[]) => void>>()
  // The files that the views in the block show, and what draws them again.
  private listed?: Entry[]
  private readonly views = new Set<(entries: Entry[]) => void>()
  // Until the block is drawn, nobody knows what it needs.
  complete = false

  constructor(private readonly fromRoot = false) {}

  private resolve(target: string, wiki: boolean, path: string, entries: Entry[]) {
    const found = resolve(target, wiki, path, entries)
    if (!this.fromRoot || found.length || wiki || !path || /^(?:#|\.{1,2}\/|\/)/.test(target.trim()))
      return found
    return resolve(target, false, '', entries)
  }

  find(target: string, wiki: boolean, path: string, entries: Entry[]) {
    const found = this.resolve(target, wiki, path, entries)
    this.made.push({ target, wiki, path, found })
    this.checked = undefined
    return found
  }
  /** Whether it shows a note, which can have diagrams in the colors of the page. */
  get notes() {
    return this.made.some(({ found }) => found.length === 1 && found[0].kind === 'note')
  }
  /** The block itself shows each new version of a file, so it doesn't have to be drawn again. */
  follow(id: string, show: (entries: Entry[]) => void) {
    this.followed.set(id, (this.followed.get(id) ?? new Set()).add(show))
  }
  /** A view in the block can show any file, so it is drawn again after each change. */
  followAll(entries: Entry[], show: (entries: Entry[]) => void) {
    this.listed = entries
    this.views.add(show)
  }
  /** Whether only files changed that are followed. It then shows them. */
  followedTo(entries: Entry[]) {
    if (!this.complete || !(this.followed.size || this.views.size)) return false
    const changed = new Set<(entries: Entry[]) => void>()
    const made = this.made.map((lookup) => ({
      ...lookup,
      found: this.resolve(lookup.target, lookup.wiki, lookup.path, entries),
    }))
    const known = made.every(({ found }, i) => {
      const before = this.made[i].found
      return (
        found.length === before.length &&
        found.every((entry, j) => {
          if (same(entry, before[j])) return true
          const show = sameFile(entry, before[j]) && this.followed.get(entry.id)
          if (show) for (const one of show) changed.add(one)
          return !!show
        })
      )
    })
    if (!known) return false
    this.made = made
    this.checked = entries
    for (const show of changed) show(entries)
    if (this.listed !== entries) for (const show of this.views) show(entries)
    this.listed = entries
    return true
  }
  /** Whether every file is still the same. Other files may have changed. */
  current(entries: Entry[]) {
    if (!this.complete || (this.views.size && this.listed !== entries)) return false
    if (this.checked === entries) return true
    const unchanged = this.made.every(({ target, wiki, path, found }) => {
      const now = this.resolve(target, wiki, path, entries)
      return now.length === found.length && now.every((entry, i) => same(entry, found[i]))
    })
    if (unchanged) this.checked = entries
    return unchanged
  }
}

const sameFile = (a: Entry, b: Entry) => a.id === b.id && a.path === b.path && a.kind === b.kind
const same = (a: Entry, b: Entry) => a === b || (sameFile(a, b) && sameContent(a, b))
