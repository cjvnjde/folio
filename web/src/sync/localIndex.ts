import type { Entry, Hit, Tag } from '../api'
import { noteTags, type TagUse } from '../markdown/noteTags'
import { properties } from '../markdown/properties'
import { hasTag } from '../markdown/tags'
import { linkTarget, resolve } from '../vault/links'
import { byName } from '../vault/noteFolders'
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
function parse(text: string, header = true) {
  const links: Target[] = []
  if (header) {
    for (const ref of properties(text).references)
      for (const link of parse(ref.text, false)) links.push({ ...link, from: link.from + ref.from })
  }
  markdownSupport.language.parser.parse(text).iterate({
    enter(node) {
      if (node.name === 'Frontmatter') return false
      if (node.name === 'Wiki' || node.name === 'WikiEmbed') {
        const written = text.slice(node.from + (node.name === 'Wiki' ? 2 : 3), node.to - 2)
        links.push({ target: linkTarget(written, true), wiki: true, from: node.from })
      } else if (node.name === 'URL' && /^(Link|Image|LinkReference)$/.test(node.node.parent?.name ?? '')) {
        const target = linkTarget(text.slice(node.from, node.to), false)
        if (!/^(?:\w+:|\/\/)/.test(target)) links.push({ target, wiki: false, from: node.node.parent!.from })
      }
    },
  })
  return links
}

function hit(entry: Entry, text: string, from: number): Hit {
  const excerpt = text.slice(Math.max(0, from - 48), from + 112).trim()
  return { id: entry.id, path: entry.path, from, excerpt }
}

// The line with a tag, cut as in internal/links/tags.go.
function tagLine(text: string, at: number) {
  const start = Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1
  let line = at ? text.slice(start, at) : ''
  if (line.length > 100) line = '…' + line.slice(-100).replace(/^\S*\s/, '')
  return (line + text.slice(at, at + 100).split(/[\r\n]/, 1)[0]).trim()
}

/**
 * Answers from the notes on this device what the server answers for all notes.
 * Reading a note's links and tags takes a while, so that is done once for a text.
 */
export class LocalIndex {
  private contents = new Map<string, Indexed>()
  constructor(private readonly repo: Pick<Repository, 'document' | 'allDocuments'>) {}

  /** Reads what is new: stored versions, and the texts that are not sent yet. */
  async refresh(entries: Entry[], unsent: () => Map<string, string>) {
    const changed = entries.filter(
      (entry) => entry.kind === 'note' && !entry.deleted && this.contents.get(entry.id)?.hash !== entry.hash,
    )
    const docs = this.contents.size
      ? await Promise.all(changed.map((entry) => this.repo.document(entry.id)))
      : await this.repo.allDocuments()
    const texts = unsent()
    for (const doc of docs) if (doc && !texts.has(doc.id)) this.set(doc.id, doc.text, doc.hash)
    for (const [id, text] of texts) this.set(id, text)
  }
  private set(id: string, text: string, hash?: string) {
    const known = this.contents.get(id)
    if (known?.text === text) known.hash = hash
    else this.contents.set(id, { text, hash })
  }
  search(query: string, folder: string, entries: Entry[]) {
    const words = new WordSearch(query)
    const found: { hit: Hit; rank: number }[] = []
    let partial = false
    for (const entry of entries) {
      if (entry.deleted || entry.kind !== 'note' || (folder && !entry.path.startsWith(folder + '/'))) continue
      const text = this.contents.get(entry.id)?.text
      if (text === undefined) {
        partial = true
        continue
      }
      const match = words.match(label(entry), text)
      if (!match || match.from < 0) continue
      const { rank, from, to } = match
      found.push({ rank, hit: { id: entry.id, path: entry.path, from, excerpt: around(text, from, to) } })
    }
    found.sort((a, b) => a.rank - b.rank || byName(a.hit.path, b.hit.path))
    return { hits: found.map(({ hit }) => hit), partial }
  }
  private tagged(entries: Entry[]) {
    const notes: { entry: Entry; text: string; tags: TagUse[] }[] = []
    let partial = false
    for (const entry of entries) {
      if (entry.deleted || entry.kind !== 'note') continue
      const doc = this.contents.get(entry.id)
      if (doc) notes.push({ entry, text: doc.text, tags: (doc.tags ??= noteTags(doc.text)) })
      else partial = true
    }
    return { notes, partial }
  }
  tags(entries: Entry[]) {
    const { notes, partial } = this.tagged(entries)
    const tags = notes.flatMap(({ entry, tags }) =>
      tags.map(({ name }): Tag => ({ name, notes: [entry.id] })),
    )
    return { tags, partial }
  }
  withTag(name: string, entries: Entry[]) {
    const { notes, partial } = this.tagged(entries)
    const hits = notes.flatMap(({ entry, text, tags }) => {
      const use = tags.find((tag) => hasTag(tag.name, name))
      return use ? [{ id: entry.id, path: entry.path, from: use.from, excerpt: tagLine(text, use.from) }] : []
    })
    return { hits, partial }
  }
  links(id: string, entries: Entry[]) {
    const inbound: Hit[] = [],
      outbound: Hit[] = []
    for (const entry of entries) {
      if (entry.deleted || entry.kind !== 'note') continue
      const doc = this.contents.get(entry.id)
      if (!doc) continue
      for (const link of (doc.links ??= parse(doc.text))) {
        const matches = resolve(link.target, link.wiki, entry.path, entries)
        if (matches.length !== 1) continue
        const target = matches[0]
        if (target.id === id) inbound.push(hit(entry, doc.text, link.from))
        if (entry.id === id) outbound.push({ ...hit(target, doc.text, link.from), from: 0 })
      }
    }
    return { inbound, outbound }
  }
}
