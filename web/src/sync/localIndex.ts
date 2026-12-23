import type { Document, Entry, Hit, Tag } from '../api'
import { noteTags, type TagUse } from '../markdown/noteTags'
import { properties } from '../markdown/properties'
import { hasTag } from '../markdown/tags'
import Fuse from 'fuse.js'
import { linkTarget, resolve } from '../vault/links'
import { markdownSupport } from '../markdown/grammar'

type Note = Pick<Document, 'id' | 'text'>
interface Target {
  target: string
  wiki: boolean
  from: number
}
interface Indexed {
  text: string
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

export class LocalIndex {
  private contents = new Map<string, Indexed>()
  constructor(notes: Note[]) {
    for (const note of notes) this.update(note)
  }
  update({ id, text }: Note) {
    if (this.contents.get(id)?.text !== text) this.contents.set(id, { text })
  }
  search(query: string, folder: string, entries: Entry[]) {
    const hits: Hit[] = []
    const fuzzy: { hit: Hit; score: number }[] = []
    let partial = false
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
    for (const entry of entries) {
      if (entry.deleted || entry.kind !== 'note' || (folder && !entry.path.startsWith(folder + '/'))) continue
      const doc = this.contents.get(entry.id)
      if (!doc) {
        partial = true
        continue
      }
      const match = pattern.exec(doc.text)
      if (match) hits.push(hit(entry, doc.text, match.index))
      else if (query.length >= 4 && query.length <= 64) {
        const result = Fuse.match(query, doc.text, {
          ignoreLocation: true,
          includeMatches: true,
          minMatchCharLength: 2,
          threshold: Math.min(3, Math.floor(query.length / 3)) / query.length,
        })
        if (!result.isMatch || !result.indices?.length) continue
        const [from] = result.indices.reduce((a, b) => (b[1] - b[0] > a[1] - a[0] ? b : a))
        fuzzy.push({ hit: hit(entry, doc.text, from), score: result.score })
      }
    }
    fuzzy.sort((a, b) => a.score - b.score)
    for (const result of fuzzy) hits.push(result.hit)
    return { hits, partial }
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
