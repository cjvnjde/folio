import { statusOf, transcribe, type Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Patch } from '../markdown/passages'
import type { Session } from '../session/session'
import { retryDelay } from '../lib/retryDelay'
import { getPrivate, namespace, putPrivate } from '../sync/storage'
import type { Vault } from '../sync/types'
import { dictatedLabel } from '../vault/dictated'
import { attachmentFolder, basename, relative } from '../vault/paths'
import { clock } from './clock'
import { addMark, addEmbed, addWords, join, type Place } from './placing'
import { pieces, soundFormat } from './sound'

/** What the parts of the app around it do for voice notes. */
export interface Surroundings {
  session: Session
  vault: Vault
  /** Whether the owner wants the words of a recording and has a model for it. */
  transcribes: boolean
  /**
   * Adds something to a note, open or not, so that it can be undone. Gives false when
   * there is nothing to add to it, and fails when it can't be changed right now.
   */
  add: (note: string, patch: (doc: { text: string; path: string }) => Patch | undefined) => Promise<boolean>
  notify: (message: string, undo?: () => void) => void
}

/** What is still to be done for a recording in the vault. It survives a reload. */
interface Job {
  asset: string
  note: string
  /** It is not in the note yet, and belongs here. */
  place?: Place
  /** The label of its mark, if the words take its place instead of a player. */
  mark?: string
  /** The owner wants to have its words. */
  wanted: boolean
  /** The words up to `until`, in seconds. Infinity is the end. */
  words: string
  until: number
  /** How much of it is done, from 0 to 1. */
  progress?: number
  error?: string
}

/** How far the words of a recording are. `ready` ones have no place in a note. */
export interface Transcription {
  state: 'waiting' | 'running' | 'failed' | 'ready'
  progress?: number
  /** It waits for a connection. */
  offline?: boolean
  error?: string
  words?: string
}

const jobsKey = 'voice-jobs'

// How long a file is missing before it is gone. Another tab may have just made it, and one
// that was asleep hears of its recordings before it hears of its files.
const patience = 60_000

/**
 * What still has to happen with the recordings in the vault: each gets its place in a note,
 * and then its words. Only one tab does that at a time, and all of them know how far it is.
 */
export class VoiceJobs {
  private jobs: Job[] = []
  private running?: { asset: string; controller: AbortController }
  private around!: Surroundings
  private working?: Promise<void>
  private again = false
  private failures = 0
  // After a failure, the next try waits until then.
  private rest = 0
  private timer = 0
  // Files that were just made. The list of the vault has them a moment later.
  private made = new Map<string, Entry>()
  /** Since when the file of a recording is not in the vault. */
  private missing = new Map<string, number>()
  // Words that no note has a place for.
  private homeless = new Set<string>()
  private life?: AbortController
  private channel?: BroadcastChannel

  constructor(private readonly changed: () => void) {}

  /** Call it with every change around it, and before anything else. */
  update(around: Surroundings) {
    const before = this.around as Surroundings | undefined
    this.around = around
    if (!this.life || !this.jobs.length || !before) return
    const { vault, transcribes } = around
    // Something may have made room for what had no place, or a way to get on.
    const other =
      vault.doc !== before.vault.doc ||
      vault.entries !== before.vault.entries ||
      vault.online !== before.vault.online ||
      vault.expired !== before.vault.expired
    if (transcribes !== before.transcribes) this.changed()
    if (other || transcribes !== before.transcribes) this.plan(1000)
  }

  start() {
    const life = (this.life = new AbortController())
    const { signal } = life
    const work = () => {
      this.rest = 0
      this.plan(0)
    }
    window.addEventListener('online', work, { signal })
    window.addEventListener('focus', work, { signal })
    document.addEventListener('visibilitychange', () => document.hidden || work(), { signal })
    if (this.around.session.trusted && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(this.name)
      this.channel.onmessage = () => void this.load()
    }
    return () => {
      life.abort()
      this.life = undefined
      this.channel?.close()
      this.running?.controller.abort()
      clearTimeout(this.timer)
    }
  }

  private get name() {
    return namespace(this.around.session) + ':voice'
  }

  /**
   * Puts a recording into the vault and into a note: as its words with a mark after them, or
   * as a player when nobody can write them down.
   */
  async attach(file: File, note: string, place: Place, seconds?: number) {
    const { vault, session, transcribes } = this.around
    const path = vault.entries.find((entry) => entry.id === note)?.path ?? ''
    const entry = await vault.upload(file, attachmentFolder(session.assets, path))
    this.made.set(entry.id, entry)
    const mark = transcribes ? dictatedLabel(seconds ? clock(Math.max(1, seconds)) : undefined) : undefined
    const job: Job = { asset: entry.id, note, place, mark, wanted: transcribes, words: '', until: 0 }
    await this.change((jobs) => [...jobs.filter(({ asset }) => asset !== entry.id), job])
    // Right away if the note is open. Another note may have to wait for the server.
    await this.addLink(job).catch(() => undefined)
    if (job.place && !this.entry(note))
      this.around.notify(`Its note is gone. The recording is ${entry.path}.`)
    this.plan(0)
  }

  /** Asks for the words of a recording in a note. */
  transcribe = (asset: string, note: string) => {
    const job = { asset, note, wanted: true, words: '', until: 0 }
    // What a failed attempt got before is still right.
    void this.change((jobs) =>
      jobs.some((other) => other.asset === asset)
        ? jobs.map((other) =>
            other.asset === asset ? { ...other, note, wanted: true, error: undefined } : other,
          )
        : [...jobs, job],
    ).then(() => this.plan(0))
  }

  /** The owner does not need the words, or doesn't want to wait for them. */
  dismiss = (asset: string) => {
    if (this.running?.asset === asset) this.running.controller.abort()
    void this.change((jobs) =>
      jobs.flatMap((job) => (job.asset !== asset ? job : job.place ? { ...job, wanted: false } : [])),
    )
  }

  /** What to show at a recording. */
  transcription(asset: string): Transcription | undefined {
    const job = this.jobs.find((other) => other.asset === asset)
    if (!job?.wanted) return
    if (job.error) return { state: 'failed', error: job.error }
    if (job.until === Infinity && this.homeless.has(asset)) return { state: 'ready', words: job.words }
    if (!this.around.transcribes) return
    if (this.running?.asset === asset || job.until === Infinity)
      return { state: 'running', progress: job.progress }
    return { state: 'waiting', offline: !this.around.vault.online || !navigator.onLine }
  }

  private entry(id: string): Entry | undefined {
    const entry = this.file(id)
    return entry?.deleted ? undefined : entry
  }
  private file(id: string) {
    return this.around.vault.entries.find((entry) => entry.id === id) ?? this.made.get(id)
  }

  /** Reads the list that is stored on this device. */
  async load() {
    const { session } = this.around
    if (session.trusted) this.jobs = (await getPrivate<Job[]>(session, jobsKey)) ?? []
    this.changed()
  }

  // Does one thing after the other, also across tabs.
  private queues = new Map<string, Promise<void>>()
  private inTurn(what: string, work: () => Promise<void>) {
    const lock = this.around.session.trusted && navigator.locks
    const run = async () => (lock ? lock.request(`${this.name}:${what}`, work) : work())
    const done = (this.queues.get(what) ?? Promise.resolve()).then(run)
    this.queues.set(
      what,
      done.catch(() => undefined),
    )
    return done
  }

  // Changes the list of jobs.
  private change(make: (jobs: Job[]) => Job[]) {
    const { session } = this.around
    const write = async () => {
      if (session.trusted) {
        const next = make((await getPrivate<Job[]>(session, jobsKey)) ?? [])
        await putPrivate(session, jobsKey, next.length ? next : undefined)
        this.jobs = next
      } else this.jobs = make(this.jobs)
      this.channel?.postMessage('jobs')
      this.changed()
    }
    return this.inTurn('list', write)
  }

  private set(asset: string, change: Partial<Job>) {
    return this.change((jobs) => jobs.map((job) => (job.asset === asset ? { ...job, ...change } : job)))
  }

  /** Goes through the jobs soon. */
  plan(delay: number) {
    clearTimeout(this.timer)
    if (this.life) this.timer = window.setTimeout(this.work, delay)
  }

  private work = () => {
    this.again = !!this.working
    if (this.working || !this.life || !this.jobs.length) return
    const pass = async () => {
      if (!this.around.session.trusted || !navigator.locks) return this.pass()
      // Only one tab sends recordings. The others see what it does.
      await navigator.locks.request(this.name, { ifAvailable: true }, async (lock) => {
        if (lock) await this.pass()
      })
    }
    this.working = pass()
      .catch(() => undefined)
      .finally(() => {
        this.working = undefined
        if (this.again) this.plan(0)
      })
  }

  private async pass() {
    await this.load()
    let later = false
    const tried = new Set<string>()
    for (;;) {
      const job = this.jobs.find(({ asset }) => !tried.has(asset))
      if (!job || !this.life) break
      tried.add(job.asset)
      // The other files of the vault have to be here to know.
      if (!this.around.vault.loading && !this.file(job.asset)) {
        const since = this.missing.get(job.asset) ?? Date.now()
        this.missing.set(job.asset, since)
        if (Date.now() - since < patience) later = true
        else await this.change((jobs) => jobs.filter(({ asset }) => asset !== job.asset))
        continue
      }
      this.missing.delete(job.asset)
      try {
        if (job.place) await this.addLink(job)
        if (job.wanted && !job.error && job.until !== Infinity) {
          if (Date.now() < this.rest) later = true
          else if (await this.listen(job)) this.failures = 0
          else {
            this.rest = Date.now() + retryDelay(++this.failures)
            later = true
          }
        }
        if (job.wanted && job.until === Infinity) await this.addText(job)
      } catch {
        // The note is not here, or it waits for the server. It gets its text later.
        later = true
      }
    }
    if (later && this.around.vault.online) this.plan(Math.max(2000, this.rest - Date.now()))
  }

  private async addLink(job: Job) {
    const { asset } = job
    await this.inTurn(`link:${asset}`, async () => {
      // Whoever had the turn before may have added it.
      await this.load()
      const now = this.jobs.find((other) => other.asset === asset)
      if (now?.place && this.entry(asset) && (await this.link(now, now.place)))
        await this.change((jobs) =>
          jobs.flatMap((other) =>
            other.asset !== asset ? other : other.wanted ? { ...other, place: undefined } : [],
          ),
        )
    })
    job.place = this.jobs.find((other) => other.asset === asset)?.place
  }

  // Tells whether the link needs a place no longer.
  private async link({ asset, note, mark, wanted }: Job, place: Place) {
    const added = await this.around.add(note, ({ text, path }) => {
      const file = this.entry(asset)!.path
      if (mark && wanted) return addMark(text, place, `[${mark}](${relative(path, file)})`)
      const label = basename(file)
        .replace(/\.[^.]+$/, '')
        .replace(/[[\]\\]/g, '\\$&')
      return addEmbed(text, place, `![${label}](${relative(path, file)})`)
    })
    // The words of a note that is gone for good can still be had from the file.
    return added || !(this.around.vault.loading || this.file(note))
  }

  // Gets the words, piece by piece. Tells whether that came to an end.
  private async listen(job: Job) {
    const { vault, transcribes } = this.around
    if (!transcribes) return true
    if (!navigator.onLine || !vault.online || vault.expired) return false
    const { asset } = job
    const controller = new AbortController()
    this.running = { asset, controller }
    this.changed()
    try {
      const entry = this.entry(asset)
      const format = entry && soundFormat(entry.path)
      if (!format) throw new Error('This recording is gone.')
      const response = await fetch(await vault.assetURL(asset), { signal: controller.signal })
      if (!response.ok) throw new Error('The recording is not on the server.')
      for await (const piece of pieces(await response.blob(), format, job.until)) {
        controller.signal.throwIfAborted()
        const words = join(job.words, await transcribe(piece.file, controller.signal))
        controller.signal.throwIfAborted()
        Object.assign(job, { words, until: piece.last ? Infinity : piece.until, progress: piece.progress })
        if (piece.last && !words) throw new Error('No words were found in this recording.')
        await this.set(asset, { words, until: job.until, progress: job.progress })
      }
      return true
    } catch (error) {
      if (controller.signal.aborted) return true
      // Without a connection it goes on by itself. All else is for the owner to decide.
      const status = statusOf(error)
      if (error instanceof TypeError || status === 401 || status === 429 || !this.around.vault.online)
        return false
      // A recording without words has no end to write down: the next try starts over.
      const failed = { error: errorMessage(error), ...(job.until === Infinity && { until: 0 }) }
      await this.set(asset, failed)
      Object.assign(job, failed)
      return true
    } finally {
      this.running = undefined
      this.changed()
    }
  }

  private looked = 0
  private async addText(job: Job) {
    const { asset, words } = job
    const { add, vault } = this.around
    if (!this.entry(asset)) return
    const put = (note: string) => add(note, (doc) => addWords(doc, this.around.vault.entries, asset, words))
    let added = await put(job.note)
    // The recording may have moved to another note. That takes a search, so not at every key.
    if (!added && (!this.homeless.has(asset) || Date.now() - this.looked > 15_000)) {
      this.looked = Date.now()
      const { hits, partial } = await vault.links(asset)
      const notes = new Set(hits.map(({ id }) => id))
      notes.delete(job.note)
      for (const note of notes) if (!added) added = await put(note)
      if (!added && partial) throw new Error('It can be in a note that is not on this device.')
    }
    if (added) {
      this.homeless.delete(asset)
      await this.change((jobs) => jobs.filter((other) => other.asset !== asset))
    } else if (!this.homeless.has(asset)) {
      this.homeless.add(asset)
      this.changed()
      this.around.notify(
        `The recording is no longer in a note. Its text waits in ${basename(this.entry(asset)!.path)}.`,
      )
    }
  }
}
