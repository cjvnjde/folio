import { getDocument } from '../api'
import type { Health } from './health'
import type { LocalCopy } from './localCopy'
import { overlay, type View } from './model'

/** Gets a note with the changes that wait to be sent, from this device if it has the latest version. */
export class NoteReader {
  constructor(
    private readonly copy: LocalCopy,
    private readonly health: Health,
    private readonly sync: () => Promise<void>,
  ) {}

  async read(id: string): Promise<View> {
    const { copy, health } = this
    await copy.load()
    const entry = copy.entry(id)
    if (entry.deleted) throw new Error('This note is in the trash.')
    if (entry.kind !== 'note') throw new Error('Not a Markdown note.')
    const cached = overlay(entry, await copy.repo.document(id), copy.data.pending)
    const restoring = copy.restoring(id)
    if (
      cached &&
      (cached.parentOpId ||
        cached.revision === entry.revision ||
        (restoring && cached.hash === entry.hash) ||
        !health.reachable)
    )
      return cached
    if (!health.reachable) throw new Error('Note not downloaded on this device.')
    // Files in the server's trash cannot be fetched until the restore lands.
    if (restoring) await this.sync()
    try {
      return await this.fetch(id)
    } catch (error) {
      health.failed(error)
      if (cached && !health.reachable) return cached
      throw error
    }
  }

  private async fetch(id: string) {
    const { copy, health } = this
    const doc = await getDocument(id, copy.signal)
    await copy.order(async () => {
      if (doc.revision >= copy.entry(id).revision) await copy.repo.cache(doc).catch(health.notSaved)
    })
    const latest = copy.entry(id)
    const source = latest.revision > doc.revision ? await copy.repo.document(id) : doc
    const view = overlay(latest, source, copy.data.pending)
    if (!view) throw new Error('The note changed while opening. Sync and try again.')
    return view
  }
}
