import { getLinks, getTagged, getTags, searchNotes, type Entry, type Hit } from '../api'
import { groupTags, withoutNotes } from '../markdown/tags'
import type { Health } from './health'
import type { LocalCopy } from './localCopy'
import { LocalIndex } from './localIndex'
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
      (index, entries) => index.search(query, folder, entries),
      signal,
    )

  tagged = (name: string, signal?: AbortSignal) =>
    this.hits(
      () => getTagged(name, signal),
      (index, entries) => index.withTag(name, entries),
      signal,
    )

  tags = async (signal?: AbortSignal) => {
    const tags = await this.ask(() => getTags(signal), signal)
    const changed = this.changed()
    if (tags && !changed.size) return { tags: groupTags(tags), partial: false }
    const { entries } = this.copy
    const local = (await this.index()).tags(tags ? entries.filter((e) => changed.has(e.id)) : entries)
    return {
      tags: groupTags([...(tags ? withoutNotes(tags, changed) : []), ...local.tags]),
      partial: local.partial,
    }
  }

  links = async (id: string, signal?: AbortSignal) => {
    if (!this.changed().size) {
      const links = await this.ask(() => getLinks(id, signal), signal)
      if (links) return links
    }
    const index = await this.index()
    signal?.throwIfAborted()
    return index.links(id, this.copy.entries)
  }

  // Returns nothing when the answer has to come from this device.
  private async ask<T>(route: () => Promise<T>, signal?: AbortSignal) {
    if (!this.health.reachable) return
    try {
      const result = await route()
      signal?.throwIfAborted()
      return result
    } catch (error) {
      signal?.throwIfAborted()
      this.health.failed(error)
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
    local: (index: LocalIndex, entries: Entry[]) => { hits: Hit[]; partial: boolean },
    signal?: AbortSignal,
  ) {
    const hits = await this.ask(route, signal)
    if (!hits) return local(await this.index(), this.copy.entries)
    const changed = this.changed()
    if (!changed.size) return { hits, partial: false }
    const found = local(
      await this.index(),
      this.copy.entries.filter((e) => changed.has(e.id)),
    )
    return { hits: [...found.hits, ...hits.filter((hit) => !changed.has(hit.id))], partial: found.partial }
  }

  private async index() {
    const { copy, note } = this
    await this.local.refresh(copy.entries, () => {
      const texts = new Map<string, string>()
      for (const op of copy.data.pending) if (op.text !== undefined) texts.set(op.entityId, op.text)
      if (note.view) texts.set(note.view.id, note.view.text)
      return texts
    })
    return this.local
  }
}
