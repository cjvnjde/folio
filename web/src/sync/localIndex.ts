import { IterMode } from '@lezer/common'
import type { Entry, Hit, Tag } from '../api'
import { byName } from '../lib/text'
import { inSlices } from '../lib/inSlices'
import { noteTags, type TagUse } from '../markdown/noteTags'
import { properties } from '../markdown/properties'
import { linkAddress } from '../markdown/references'
import { hasTag } from '../markdown/tags'
import { searchedPath } from '../vault/fileTypes'
import { linkTarget, resolve } from '../vault/links'
import { label } from '../vault/titles'
import { markdownSupport } from '../markdown/grammar'
import type { Repository } from './storage'
import { around, WordSearch } from './wordSearch'

interface Target {
  target: string
  wiki: boolean
  from: number
}
interface Indexed {
  text: string
  /** Of the stored version with this text. A text that is not sent yet has none. */
  hash?: string
  links?: Target[]
  tags?: TagUse[]
}

// Use the editor's grammar so examples in comments and code do
// not create backlinks. Resolve against the current (possibly offline) tree.
// internal/links/parse.go finds the same links.
function parse(text: string, header = true) {
  const links: Target[] = []
  if (header) {
    for (const ref of properties(text).references)
      for (const link of parse(ref.text, false)) links.push({ ...link, from: link.from + ref.from })
  }
  const tree = markdownSupport.language.parser.parse(text)
  const doc = { sliceString: (from: number, to?: number) => text.slice(from, to) }
  // How many links there were before each <code> that is still open.
  const open: number[] = []
  tree.iterate({
    mode: IterMode.IgnoreMounts,
    enter({ name, from, to, node }) {
      if (name === 'Frontmatter') return false
      if (name === 'Wiki' || name === 'WikiEmbed') {
        const written = text.slice(from + (name === 'Wiki' ? 2 : 3), to - 2)
        links.push({ target: linkTarget(written, true), wiki: true, from })
      } else if (name === 'Link' || name === 'Image') {
        const address = linkAddress(tree, doc, node)
        const target = address === undefined ? undefined : linkTarget(address, false)
        if (target !== undefined && !/^(?:\w+:|\/\/)/.test(target)) links.push({ target, wiki: false, from })
      } else if (name === 'HTMLTag') {
        const tag = text.slice(from, to)
        if (/^<\/code\s*>/i.test(tag)) links.length = open.pop() ?? links.length
        else if (/^<code[\s>]/i.test(tag) && !tag.endsWith('/>')) open.push(links.length)
      }
    },
  })
  return links
}

const tagsOf = (note: Indexed) => (note.tags ??= noteTags(note.text))

function hit({ id, path }: Entry, text: string, from: number, to: number): Hit {
  return { id, path, from, excerpt: around(text, from, to) }
}

// The line with a tag, cut as in internal/links/tags.go.
function tagLine(text: string, at: number) {
  const first = Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1
  // An emoji has two units, and counts as one character.
  const before = Array.from(at ? text.slice(Math.max(first, at - 202), at) : '')
  const after = Array.from(text.slice(at, at + 200).split(/[\r\n]/, 1)[0])
  const start = before.slice(-100).join(''),
    end = after.slice(0, 100).join('')
  return ((before.length > 100 ? '…' + start.replace(/^\S*\s/, '') : start) + end).trim()
}

/** What was found in the notes on this device. */
export interface LocalHits {
  hits: Hit[]
  /** Those with typos. They come after all others. */
  loose?: Hit[]
  /** Whether some notes are not on this device. */
  partial: boolean
}

/**
 * Answers from the notes on this device what the server answers for all notes.
 * That can take seconds with thousands of notes, so the page gets turns in
 * between. Reading a note's links and tags is done once for a text.
 */
export class LocalIndex {
  private contents = new Map<string, Indexed>()
  private refreshed: Promise<unknown> = Promise.resolve()
  constructor(private readonly repo: Pick<Repository, 'document' | 'allDocuments'>) {}

  /** Reads what is new in these notes: stored versions, and the texts that are not sent yet. */
  refresh(entries: Entry[], unsent: () => Map<string, string>) {
    // One after the other, so that none reads again what another one is reading.
    const next = this.refreshed.then(() => this.load(entries, unsent))
    this.refreshed = next.catch(() => {})
    return next
  }
  private async load(entries: Entry[], unsent: () => Map<string, string>) {
    const changed = entries.filter(
      (entry) => entry.kind === 'note' && !entry.deleted && this.contents.get(entry.id)?.hash !== entry.hash,
    )
    const docs =
      changed.length > 100
        ? await this.repo.allDocuments()
        : await Promise.all(changed.map((entry) => this.repo.document(entry.id)))
    const texts = unsent()
    for (const doc of docs) if (doc && !texts.has(doc.id)) this.set(doc.id, doc.text, doc.hash)
    for (const [id, text] of texts) this.set(id, text)
  }
  private set(id: string, text: string, hash?: string) {
    const known = this.contents.get(id)
    if (known?.text === text) known.hash = hash
    else this.contents.set(id, { text, hash })
  }

  // Looks into each of these notes. Tells whether some are missing.
  private async each(
    entries: Entry[],
    look: (entry: Entry, note: Indexed) => void,
    signal: AbortSignal | undefined,
  ) {
    let partial = false
    await inSlices(
      entries,
      (entry) => {
        if (entry.deleted || entry.kind !== 'note') return
        const note = this.contents.get(entry.id)
        if (note) look(entry, note)
        else partial = true
      },
      signal,
    )
    return partial
  }

  async search(query: string, folder: string, entries: Entry[], signal?: AbortSignal): Promise<LocalHits> {
    const words = new WordSearch(query)
    const found: { hit: Hit; rank: number }[] = []
    const inside = folder ? entries.filter((entry) => entry.path.startsWith(folder + '/')) : entries
    const partial = await this.each(
      inside,
      (entry, { text }) => {
        const match = words.match(label(entry), text)
        if (match && match.from >= 0)
          found.push({ rank: match.rank, hit: hit(entry, text, match.from, match.to) })
      },
      signal,
    )
    found.sort((a, b) => a.rank - b.rank || byName(a.hit.path, b.hit.path))
    const exact = found.filter(({ rank }) => rank < 2).length
    const hits = found.map(({ hit }) => hit)
    // The server finds text in these files too, and the device has none of it.
    const documents = inside.some(
      ({ kind, path, deleted }) => kind === 'asset' && !deleted && searchedPath.test(path),
    )
    return { hits: hits.slice(0, exact), loose: hits.slice(exact), partial: partial || documents }
  }

  async tags(entries: Entry[], signal?: AbortSignal) {
    const tags: Tag[] = []
    const partial = await this.each(
      entries,
      (entry, note) => {
        for (const { name } of tagsOf(note)) tags.push({ name, notes: [entry.id] })
      },
      signal,
    )
    return { tags, partial }
  }

  async withTag(name: string, entries: Entry[], signal?: AbortSignal): Promise<LocalHits> {
    const hits: Hit[] = []
    const partial = await this.each(
      entries,
      (entry, note) => {
        const use = tagsOf(note).find((tag) => hasTag(tag.name, name))
        if (use)
          hits.push({ id: entry.id, path: entry.path, from: use.from, excerpt: tagLine(note.text, use.from) })
      },
      signal,
    )
    return { hits, partial }
  }

  /** The links to a file in these notes. All entries are needed to see where a link leads. */
  async links(id: string, notes: Entry[], entries: Entry[], signal?: AbortSignal): Promise<LocalHits> {
    const hits: Hit[] = []
    const partial = await this.each(
      notes,
      (entry, note) => {
        for (const link of (note.links ??= parse(note.text))) {
          const targets = resolve(link.target, link.wiki, entry.path, entries)
          if (targets.length === 1 && targets[0].id === id)
            hits.push(hit(entry, note.text, link.from, link.from))
        }
      },
      signal,
    )
    return { hits, partial }
  }
}
