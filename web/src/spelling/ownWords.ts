import { changeWords, getWords } from '../api'
import { oneForm } from '../lib/text'
import type { Session } from '../session/session'
import { changePrivate, getPrivate } from '../sync/storage'
import { whenBack } from './whenBack'

interface Kept {
  words: string[]
  /** What the server doesn't know yet: words that were added (true) or removed. */
  unsent: [string, boolean][]
}
const key = 'words'

// Both apostrophes and both ways to write an accent are the same word.
const plain = (word: string) => oneForm(word).replaceAll('’', "'")

/**
 * The words that the owner added to the dictionary. The server has them for all devices. A
 * change shows at once, stays on a trusted device and is sent when the server can be reached.
 */
export class OwnWords {
  private saved = new Set<string>()
  private unsent = new Map<string, boolean>()
  private readonly watchers = new Set<() => void>()
  private loaded?: Promise<void>
  private sending = false

  constructor(private readonly session: Session) {}

  /** Follows the server until the returned function is called. */
  start() {
    const sync = () => void this.sync()
    this.loaded ??= this.load()
    void this.loaded.then(sync)
    return whenBack(sync)
  }

  /** Calls back when the words change. */
  watch(update: () => void) {
    this.watchers.add(update)
    return () => void this.watchers.delete(update)
  }

  private includes = (word: string) => this.unsent.get(word) ?? this.saved.has(word)

  /** The entry that makes a word right: the word itself, in small letters, or without an English ’s. */
  entry(word: string) {
    const whole = plain(word)
    const forms = [whole, whole.replace(/'s$/, '')]
    return forms.flatMap((form) => [form, form.toLowerCase()]).find(this.includes)
  }
  has(word: string) {
    return this.entry(word) !== undefined
  }

  add(word: string) {
    this.change(plain(word), true)
  }
  remove(word: string) {
    this.change(plain(word), false)
  }
  private change(word: string, own: boolean) {
    this.unsent.set(word, own)
    this.report()
    void this.keep((unsent) => unsent.set(word, own))
    void this.sync()
  }

  private report() {
    for (const update of this.watchers) update()
  }

  private async load() {
    if (!this.session.trusted) return
    const kept = await getPrivate<Kept>(this.session, key).catch(() => undefined)
    if (!kept) return
    this.saved = new Set(kept.words)
    // What was changed while this loaded is newer.
    this.unsent = new Map([...kept.unsent, ...this.unsent])
    this.report()
  }
  // Another tab can have words that are not sent yet, and they stay.
  private async keep(change: (unsent: Map<string, boolean>) => void, words?: string[]) {
    if (!this.session.trusted) return
    // Without room on the device, they are still here until the page closes.
    await changePrivate<Kept>(this.session, key, (kept) => {
      const unsent = new Map(kept?.unsent)
      change(unsent)
      return { words: words ?? kept?.words ?? [], unsent: [...unsent] }
    }).catch(() => {})
  }

  private async sync() {
    if (this.sending) return
    this.sending = true
    const sent = [...this.unsent]
    const words = (own: boolean) => sent.filter(([, added]) => added === own).map(([word]) => word)
    try {
      const answer = await (sent.length
        ? changeWords({ add: words(true), remove: words(false) })
        : getWords())
      this.saved = new Set(answer.words)
      const settle = (unsent: Map<string, boolean>) => {
        for (const [word, own] of sent) if (unsent.get(word) === own) unsent.delete(word)
      }
      settle(this.unsent)
      this.report()
      await this.keep(settle, answer.words)
    } catch {
      // Offline, or signed out. The next time it is asked again.
      return
    } finally {
      this.sending = false
    }
    if (this.unsent.size) void this.sync()
  }
}
