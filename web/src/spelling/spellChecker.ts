import { oneForm } from '../lib/text'
import { isLanguage } from './dictionaries'
import { openWorker, type Known } from './openWorker'
import type { OwnDictionaries } from './ownDictionaries'
import type { OwnWords } from './ownWords'
import type { Question } from './spelling.worker'

// After a dictionary could not be loaded, such as offline, this long in milliseconds.
const pause = 30_000

/**
 * Knows which words are right. A worker looks them up, because a dictionary takes a moment to
 * load, and hard words take one to correct. Each word is looked up once.
 */
export class SpellChecker {
  private worker?: ReturnType<typeof openWorker>
  private failedAt = -Infinity
  private readonly known = new Map<string, boolean>()
  private readonly corrections = new Map<string, string[]>()
  // What the worker was asked and has not answered.
  private readonly asked = new Set<string>()
  private readonly waiting = new Map<string, ((suggestions: string[]) => void)[]>()
  private batch: string[] = []
  private readonly watchers = new Set<() => void>()
  private readonly unwatch: () => void

  constructor(
    private readonly languages: string[],
    readonly own: OwnWords,
    private readonly dictionaries: OwnDictionaries,
  ) {
    this.unwatch = own.watch(this.report)
  }

  close() {
    this.unwatch()
    this.watchers.clear()
    this.stop()
  }

  /** Calls back when more words are known. */
  watch(update: () => void) {
    this.watchers.add(update)
    return () => void this.watchers.delete(update)
  }
  private report = () => {
    for (const update of this.watchers) update()
  }

  /** Whether a word is right. Undefined says that the answer is on its way. */
  isRight(word: string) {
    if (this.own.has(word)) return true
    word = oneForm(word)
    const known = this.known.get(word)
    if (known === undefined && !this.asked.has(word) && this.start()) {
      this.asked.add(word)
      if (this.batch.push(word) === 1) queueMicrotask(this.send)
    }
    return known
  }
  private send = () => {
    if (this.batch.length) this.ask({ words: this.batch })
    this.batch = []
  }

  /** What was probably meant, the best first. Empty when there is no idea. */
  async suggest(word: string) {
    word = oneForm(word)
    const known = this.corrections.get(word)
    if (known || !this.start()) return known ?? []
    return new Promise<string[]>((resolve) => {
      const others = this.waiting.get(word)
      if (others) return void others.push(resolve)
      this.waiting.set(word, [resolve])
      this.ask({ correct: word })
    })
  }
  /** The same, if it is known already. */
  suggested(word: string) {
    return this.corrections.get(oneForm(word))
  }

  private ask(question: Question) {
    this.worker?.ask(question)
  }

  // Tells whether there is a worker to ask.
  private start() {
    if (this.worker) return true
    if (performance.now() - this.failedAt < pause) return false
    const worker = openWorker(this.hear, this.fail)
    this.worker = worker
    const { dictionaries, languages } = this
    void Promise.all(
      languages.map(async (language) => (isLanguage(language) ? language : dictionaries.files(language))),
    ).then(
      (dictionaries) => worker.ask({ dictionaries }),
      () => worker === this.worker && this.fail(),
    )
    return true
  }

  private hear = (answer: Known) => {
    if ('correct' in answer) {
      const { correct, suggestions } = answer
      this.corrections.set(correct, suggestions)
      for (const resolve of this.waiting.get(correct) ?? []) resolve(suggestions)
      this.waiting.delete(correct)
      return
    }
    for (const word of answer.words) {
      this.asked.delete(word)
      this.known.set(word, true)
    }
    for (const word of answer.wrong) this.known.set(word, false)
    if (answer.wrong.length) this.report()
  }

  private fail = () => {
    this.failedAt = performance.now()
    this.stop()
  }
  private stop() {
    this.worker?.close()
    this.worker = undefined
    this.batch = []
    this.asked.clear()
    for (const resolve of [...this.waiting.values()].flat()) resolve([])
    this.waiting.clear()
  }
}
