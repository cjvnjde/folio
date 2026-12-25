import {
  addDictionary,
  getDictionaries,
  getDictionary,
  removeDictionary,
  type Dictionary,
  type DictionaryFiles,
} from '../api'
import type { Session } from '../session/session'
import { getPrivate, putPrivate } from '../sync/storage'
import { whenBack } from './whenBack'

const listKey = 'dictionaries'
const filesKey = (id: string) => `dictionary:${id}`

/**
 * The dictionaries that the owner uploaded. The server has them for all devices. A trusted
 * device keeps the ones that it uses, to check the spelling offline.
 */
export class OwnDictionaries {
  /** Undefined until this device or the server has told. */
  list?: Dictionary[]
  private readonly watchers = new Set<() => void>()
  private loaded?: Promise<void>
  // Counts what was asked and changed. An answer from before a change is too old.
  private turn = 0

  constructor(private readonly session: Session) {}

  /** Follows the server until the returned function is called. */
  start() {
    this.loaded ??= this.load()
    void this.loaded.then(this.sync)
    return whenBack(this.sync)
  }

  /** Calls back when the list changes. */
  watch = (update: () => void) => {
    this.watchers.add(update)
    return () => void this.watchers.delete(update)
  }

  /** The files of one, from this device if it has them. */
  async files(id: string) {
    const kept = await this.kept<DictionaryFiles>(filesKey(id))
    if (kept) return kept
    const files = await getDictionary(id)
    void this.keep(filesKey(id), files)
    return files
  }

  async add(name: string, files: DictionaryFiles) {
    const added = await addDictionary({ name, ...files })
    this.show([...(this.list ?? []).filter(({ id }) => id !== added.id), added])
    return added
  }
  async remove(id: string) {
    await removeDictionary(id)
    this.show((this.list ?? []).filter((other) => other.id !== id))
  }

  private async load() {
    const kept = await this.kept<Dictionary[]>(listKey)
    if (kept && !this.list) this.show(kept)
  }
  private sync = async () => {
    const turn = ++this.turn
    // Offline, the last ones stay.
    const list = await getDictionaries().catch(() => undefined)
    if (list && turn === this.turn) this.show(list)
  }

  private show(list: Dictionary[]) {
    this.turn++
    const gone = (this.list ?? []).filter(({ id }) => !list.some((other) => other.id === id))
    this.list = list.toSorted((a, b) => a.name.localeCompare(b.name))
    for (const update of this.watchers) update()
    void this.keep(listKey, this.list)
    for (const { id } of gone) void this.keep(filesKey(id), undefined)
  }

  private async kept<T>(key: string) {
    return this.session.trusted ? getPrivate<T>(this.session, key).catch(() => undefined) : undefined
  }
  private async keep(key: string, value: unknown) {
    // Without room on the device, the server is asked again the next time.
    if (this.session.trusted) await putPrivate(this.session, key, value).catch(() => {})
  }
}
