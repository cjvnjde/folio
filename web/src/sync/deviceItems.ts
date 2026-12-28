import { readStored, store, storedKeys } from '../lib/storage'

/**
 * Small things about notes that a device keeps beside them, such as sizes of blocks. Without
 * "Keep me signed in", nothing stays in the browser and the page has them.
 */
export class DeviceItems {
  private page?: Map<string, string>

  /** Each of the keys starts like one of these. */
  constructor(private readonly prefixes: string[]) {}

  read(key: string) {
    return this.page ? (this.page.get(key) ?? null) : readStored(key)
  }

  /** Keeps a text, or removes it with null. Tells whether that worked. */
  write(key: string, value: string | null) {
    if (!this.page) return store(key, value)
    if (value === null) this.page.delete(key)
    else this.page.set(key, value)
    return true
  }

  /** The keys that start like this, without that part. */
  names(prefix: string) {
    const keys = this.page ? [...this.page.keys()] : storedKeys(prefix)
    return keys.flatMap((key) => (key.startsWith(prefix) ? key.slice(prefix.length) : []))
  }

  /** Says where the items are from now on. What was in the other place moves there. */
  open(trusted: boolean) {
    const before = this.page
    this.page = trusted ? undefined : (before ?? new Map())
    if (trusted) for (const [key, value] of before ?? []) store(key, value)
    else
      for (const key of this.stored()) {
        this.page!.set(key, readStored(key)!)
        store(key, null)
      }
  }

  /** Forgets all of them on this device. */
  clear() {
    this.page?.clear()
    for (const key of this.stored()) store(key, null)
  }

  private stored() {
    return this.prefixes.flatMap(storedKeys)
  }
}
