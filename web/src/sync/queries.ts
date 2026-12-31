import { getLinks, getTagged, getTags, searchNotes, searchSemantic, type Entry, type Hit } from '../api'
import { byName } from '../lib/text'
import { groupTags, withoutNotes } from '../markdown/tags'
import type { Health } from './health'
import type { LocalCopy } from './localCopy'
import { LocalIndex, type LocalHits } from './localIndex'
import type { OpenNote } from './openNote'

/**
 * Finds notes by text, tags and links. The server answers while it can be
 * reached, and this device adds what the server doesn't know yet. Without the
 * server, the notes on this device have to do.
 */
export class Queries {
  private readonly local: LocalIndex

  constructor(
    private readonly copy: LocalCopy,
    private readonly health: Health,
    private readonly note: OpenNote,
  ) {
    this.local = new LocalIndex(copy.repo)
  }

  search = (query: string, folder: string, signal?: AbortSignal) =>
    this.hits(
      () => searchNotes(query, folder, signal),
      (index, notes) => index.search(query, folder, notes, signal),
      ({ hits, loose = [] }, others) => [...hits, ...others, ...loose],
      signal,
    )

  searchSemantic = async (query: string, folder: string, signal?: AbortSignal): Promise<Hit[]> => {
    const hits = await this.ask(() => searchSemantic(query, folder, signal), signal)
    return hits ?? []
  }

  tagged = (name: string, signal?: AbortSignal) =>
    this.hits(
      () => getTagged(name, signal),
      (index, notes) => index.withTag(name, notes, signal),
      byPath,
      signal,
    )

  tags = async (signal?: AbortSignal) => {
    const tags = await this.ask(() => getTags(signal), signal)
    const changed = this.changed()
    if (tags && !changed.size) return { tags: groupTags(tags), partial: false }
    const { entries } = this.copy
    const notes = tags ? entries.filter((e) => changed.has(e.id)) : entries
    const local = await (await this.index(notes)).tags(notes, signal)
    return {
      tags: groupTags([...(tags ? withoutNotes(tags, changed) : []), ...local.tags]),
      partial: local.partial,
    }
  }

  links = (id: string, signal?: AbortSignal) =>
    this.hits(
      async () => (await getLinks(id, signal)).inbound,
      (index, notes) => index.links(id, notes, this.copy.entries, signal),
      byPath,
      signal,
    )

  // Returns nothing when the answer has to come from this device.
  private async ask<T>(route: () => Promise<T>, signal?: AbortSignal) {
    if (!this.health.reachable) return
    try {
      const result = await route()
      signal?.throwIfAborted()
      return result
    } catch (error) {
      signal?.throwIfAborted()
      this.health.missed(error)
      if (this.health.reachable) throw error
    }
  }

  // The files with changes that the server doesn't have yet.
  private changed() {
    const ids = new Set(this.copy.data.pending.map((op) => op.entityId))
    if (this.note.unsaved) ids.add(this.note.view!.id)
    return ids
  }

  // Combines the server's hits with those in notes it has yet to receive.
  private async hits(
    route: () => Promise<Hit[]>,
    local: (index: LocalIndex, notes: Entry[]) => Promise<LocalHits>,
    merge: (found: LocalHits, others: Hit[]) => Hit[],
    signal?: AbortSignal,
  ) {
    const hits = await this.ask(route, signal)
    const changed = this.changed()
    if (hits && !changed.size) return { hits, partial: false }
    const { entries } = this.copy
    const notes = hits ? entries.filter((e) => e.kind === 'note' && changed.has(e.id)) : entries
    const found = await local(await this.index(notes), notes)
    const others = hits?.filter((hit) => !changed.has(hit.id)) ?? []
    return { hits: merge(found, others), partial: found.partial }
  }

  // Knows these notes, with what is not sent yet.
  private async index(notes: Entry[]) {
    const { copy, note } = this
    await this.local.refresh(notes, () => {
      const texts = new Map<string, string>()
      for (const op of copy.data.pending) if (op.text !== undefined) texts.set(op.entityId, op.text)
      if (note.view) texts.set(note.view.id, note.view.text)
      return texts
    })
    return this.local
  }
}

const byPath = ({ hits }: LocalHits, others: Hit[]) =>
  [...hits, ...others].sort((a, b) => byName(a.path, b.path))
