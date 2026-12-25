import type { Session } from '../session/session'
import { dropPrivate, listPrivate, namespace, putPrivate } from '../sync/storage'
import type { Place } from './placing'

/** A recording that is not a file of the vault yet. */
export interface Take {
  id: string
  /** The note it was started in, and where. */
  note: string
  place: Place
  /** The name of its file, without the ending. */
  name: string
  /** What the browser records. */
  type: string
  /** The owner threw it away, but can still take that back. */
  discarded?: boolean
}

const meta = 'take:'
const sound = (id: string) => `sound:${id}:`

/**
 * The recordings on this device. Each second of sound is stored as it comes in, so a
 * page that is closed, a phone that is locked or a browser that breaks can't take more
 * than that away. A device that is not trusted keeps them in memory.
 */
export class Takes {
  private memory = new Map<string, unknown>()
  // The tab that records a take holds its lock until the take is a file.
  private release = new Map<string, () => void>()

  constructor(private readonly session: Session) {}

  private async put(key: string, value: unknown) {
    if (this.session.trusted) await putPrivate(this.session, key, value)
    else this.memory.set(key, value)
  }
  private async list<T>(prefix: string) {
    if (this.session.trusted) return listPrivate<T>(this.session, prefix)
    const keys = [...this.memory.keys()].filter((key) => key.startsWith(prefix)).sort()
    return keys.map((key) => this.memory.get(key) as T)
  }
  private async drop(prefix: string) {
    if (this.session.trusted) await dropPrivate(this.session, prefix)
    else for (const key of this.memory.keys()) if (key.startsWith(prefix)) this.memory.delete(key)
  }

  private lock = (id: string) => `${namespace(this.session)}:${sound(id)}`

  /** Stores what is known about a recording. The first time, this tab takes it over. */
  async keep(take: Take) {
    if (!this.release.has(take.id)) await this.hold(take.id)
    await this.put(meta + take.id, take)
  }

  // Tells whether nobody else has it.
  private async hold(id: string) {
    if (!navigator.locks) {
      this.release.set(id, () => undefined)
      return true
    }
    return new Promise<boolean>((resolve, reject) => {
      navigator.locks
        .request(this.lock(id), { ifAvailable: true }, (lock) => {
          resolve(!!lock)
          if (lock) return new Promise<void>((done) => this.release.set(id, done))
        })
        .catch(reject)
    })
  }

  async append(id: string, index: number, chunk: ArrayBuffer) {
    await this.put(sound(id) + String(index).padStart(8, '0'), chunk)
  }

  async sound(take: Take) {
    return new Blob(await this.list<ArrayBuffer>(sound(take.id)), { type: take.type })
  }

  async forget(id: string) {
    await this.drop(sound(id))
    await this.drop(meta + id)
    this.release.get(id)?.()
    this.release.delete(id)
  }

  /** Whether a recording is here that is not a file yet: of this tab, or of another one. */
  async unsaved() {
    return (await this.list<Take>(meta)).some((take) => !take.discarded)
  }

  /** Recordings that broke off, for example when the browser was closed. */
  async left() {
    const found: Take[] = []
    for (const take of await this.list<Take>(meta)) {
      if (this.release.has(take.id) || !(await this.hold(take.id))) continue
      if (take.discarded) await this.forget(take.id)
      else found.push(take)
    }
    return found
  }
}

/**
 * Refuses to clear a device that has a recording which is not a file yet. A session that
 * does not stay signed in would remove it, and could not save it first.
 */
export async function keepTakes(device: Session) {
  if (await new Takes(device).unsaved())
    throw new Error(
      'This device has a recording that is not saved yet. Choose “Keep me signed in” to save it, then sign out.',
    )
}
