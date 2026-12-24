import { assetPath } from '../api'
import { demo } from '../lib/demo'
import { imagePath } from '../vault/fileTypes'
import type { Health } from './health'
import type { LocalCopy } from './localCopy'
import { sameContent } from './model'

const largest = 32 * 1024 ** 2

/** Addresses under which the page can show attachments, for as long as it is open. */
export class AssetUrls {
  private urls = new Map<string, { hash: string; url: string }>()

  constructor(
    private readonly copy: LocalCopy,
    private readonly health: Health,
  ) {}

  url = async (id: string) => {
    const { copy, health } = this
    const entry = copy.entry(id)
    if (entry.deleted) throw new Error('Attachment is in the trash.')
    const existing = this.urls.get(id)
    if (existing?.hash === entry.hash) return existing.url
    let blob = await copy.bytes(entry)
    if (!blob) {
      if (!health.reachable) throw new Error('Attachment not downloaded on this device.')
      // A player or a download link can't ask the demo, which has no server.
      if (!demo && (!imagePath.test(entry.path) || entry.size > largest)) return assetPath(entry.id)
      // Even a non-persistent session reuses decoded image URLs in memory.
      // Never put authenticated files in the shared HTTP cache.
      blob = await copy.repo.download(entry, copy.signal)
    }
    const current = this.urls.get(id)
    if (current?.hash === entry.hash) return current.url
    const latest = copy.entry(id)
    if (copy.signal.aborted || latest.deleted || latest.hash !== entry.hash)
      throw new Error('Attachment changed.')
    const safe = /^(?:image\/(?:png|jpeg|gif|webp|avif)|video\/|audio\/)/i.test(blob.type)
    const url = URL.createObjectURL(safe ? blob : blob.slice(0, blob.size, 'application/octet-stream'))
    this.urls.set(id, { hash: entry.hash, url })
    if (current) URL.revokeObjectURL(current.url)
    return url
  }

  /** Drops the addresses of files that changed or went away. */
  update() {
    if (!this.urls.size) return
    const files = new Map(
      this.copy.entries.filter((e) => e.kind === 'asset' && !e.deleted).map((e) => [e.id, e]),
    )
    for (const [id, shown] of this.urls) {
      const file = files.get(id)
      if (!file) {
        URL.revokeObjectURL(shown.url)
        this.urls.delete(id)
      } else if (sameContent({ hash: shown.hash, revision: 0 }, file)) {
        // A picture on the page keeps its URL when its upload is confirmed.
        shown.hash = file.hash
      }
    }
  }

  clear() {
    for (const { url } of this.urls.values()) URL.revokeObjectURL(url)
    this.urls.clear()
  }
}
