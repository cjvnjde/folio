import { useSyncExternalStore } from 'react'
import { statusOf, transcribe, type Entry } from '../api'
import { errorMessage } from '../lib/errors'
import type { Patch } from '../markdown/passages'
import type { Session } from '../session/session'
import { retryDelay } from '../sync/retryDelay'
import { getPrivate, namespace, outOfSpace, putPrivate } from '../sync/storage'
import type { Vault } from '../sync/types'
import { attachmentFolder, basename, relative } from '../vault/paths'
import { addSound, addWords, join, type Place } from './placing'
import { Recorder } from './recorder'
import { finished, pieces, soundFormat } from './sound'
import { Takes, type Take } from './takes'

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

/** The recording that is being made. */
export interface Recording {
  id: string
  note: string
  place: Place
  phase: 'starting' | 'recording' | 'paused' | 'saving' | 'failed'
  /** Nothing comes from the microphone. */
  silent?: boolean
  error?: string
  /** The sound is there, but it could not be saved. */
  kept?: boolean
}

/** What is still to be done for a recording in the vault. It survives a reload. */
interface Job {
  asset: string
  note: string
  /** It is not in the note yet, and belongs here. */
  place?: Place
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

export interface VoiceState {
  recording?: Recording
  /** The recorder is on the screen. */
  visible: boolean
}

const jobsKey = 'voice-jobs'

/**
 * Voice notes of one workspace: the recording that is being made, and what still has
 * to happen with earlier ones. It knows nothing about the page and goes on while the
 * owner looks at other notes.
 */
export class VoiceNotes {
  private listeners = new Set<() => void>()
  private state: VoiceState = { visible: false }
  private jobs: Job[] = []
  private running?: { asset: string; controller: AbortController }
  private around!: Surroundings
  private takes!: Takes
  private recorder?: Recorder
  private take?: Take
  // Where the recorder is now, as long as its note is open.
  private follow?: () => Place
  private showRecorder?: () => void
  private working?: Promise<void>
  private again = false
  private failures = 0
  // After a failure, the next try waits until then.
  private rest = 0
  private timer = 0
  // Files that were just made. The list of the vault has them a moment later.
  private made = new Map<string, Entry>()
  // Words that no note has a place for.
  private homeless = new Set<string>()
  private life?: AbortController
  private channel?: BroadcastChannel

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  snapshot = () => this.state

  private emit(change: Partial<VoiceState> = {}) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }
  private show(change: Partial<Recording>) {
    if (this.state.recording) this.emit({ recording: { ...this.state.recording, ...change } })
  }

  /** Call it with every change around it, and before anything else. */
  update(around: Surroundings) {
    const before = this.around as Surroundings | undefined
    this.around = around
    this.takes ??= new Takes(around.session)
    if (!this.life || !this.jobs.length || !before) return
    const { vault, transcribes } = around
    // Something may have made room for what had no place, or a way to get on.
    const other =
      vault.doc !== before.vault.doc ||
      vault.entries !== before.vault.entries ||
      vault.online !== before.vault.online ||
      vault.expired !== before.vault.expired
    if (transcribes !== before.transcribes) this.emit()
    if (other || transcribes !== before.transcribes) this.plan(1000)
  }

  start = () => {
    const life = (this.life = new AbortController())
    const { signal } = life
    const work = () => {
      this.rest = 0
      this.plan(0)
    }
    const save = () => this.recorder?.save()
    window.addEventListener('online', work, { signal })
    window.addEventListener('focus', work, { signal })
    window.addEventListener('pagehide', save, { signal })
    window.addEventListener('beforeunload', this.warn, { signal })
    document.addEventListener('visibilitychange', () => (document.hidden ? save() : work()), { signal })
    const { session } = this.around
    if (session.trusted && typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(this.name)
      this.channel.onmessage = () => void this.load()
    }
    void this.recover().catch(() => undefined)
    return () => {
      life.abort()
      this.life = undefined
      this.channel?.close()
      this.running?.controller.abort()
      clearTimeout(this.timer)
      this.recorder?.stop()
    }
  }

  private get name() {
    return namespace(this.around.session) + ':voice'
  }

  // A second question in front of a recording that goes on. It would be saved anyway.
  private warn = (event: BeforeUnloadEvent) => {
    if (!this.busy) return
    event.preventDefault()
    event.returnValue = true
  }

  /** Whether a recording would be lost or cut off by leaving now. */
  get busy() {
    return !!this.recorder || !!this.state.recording?.kept
  }

  // ————— Recording

  /** Starts to record at a place in a note. */
  async record(note: string, place: Place) {
    if (this.state.recording && this.state.recording.phase !== 'failed') return
    if (this.state.recording?.kept) return
    const { session } = this.around
    const id = crypto.randomUUID()
    const take: Take = { id, note, place, name: recordingName(new Date()), type: '' }
    const recorder = new Recorder(id, this.takes, session.uploadLimit * 0.95, {
      changed: () => {
        if (this.recorder === recorder && recorder.phase !== 'ended')
          this.show({ phase: recorder.phase, silent: recorder.silent })
      },
      ended: (reason) => void this.ended(take, reason),
    })
    this.recorder = recorder
    this.take = take
    this.emit({ recording: { id, note, place, phase: 'starting' }, visible: true })
    try {
      await recorder.start()
      if (this.recorder !== recorder) return
      take.type = recorder.type
      await this.takes.keep(take)
    } catch (error) {
      if (this.recorder !== recorder) return
      recorder.stop()
      this.recorder = undefined
      this.show({ phase: 'failed', error: errorMessage(error) })
    }
  }

  pause = () => this.recorder?.pause()
  resume = () => this.recorder?.resume()
  level = () => this.recorder?.level() ?? 0
  seconds = () => this.recorder?.seconds() ?? 0
  stop = () => {
    this.show({ phase: 'saving' })
    this.recorder?.stop()
  }

  // The recorder has nothing more to give.
  private async ended(take: Take, reason?: string) {
    if (this.take !== take) return
    this.recorder = undefined
    if (take.discarded) return
    this.show({ phase: 'saving' })
    const saved = await this.save(take, reason)
    if (saved && reason) this.around.notify(`${reason} What was recorded until then is in the note.`)
  }

  // Makes a file of what is on the device and puts it into the note.
  private async save(take: Take, reason?: string) {
    try {
      const sound = await this.takes.sound(take)
      if (!sound.size) {
        await this.takes.forget(take.id)
        if (this.take === take)
          this.show({ phase: 'failed', error: reason ?? 'No sound came from the microphone.' })
        return false
      }
      const { blob, ext } = await finished(sound)
      const file = new File([blob], `${take.name}.${ext}`, { type: blob.type })
      await this.attach(file, take.note, this.placed(take))
      await this.takes.forget(take.id)
      if (this.take === take) this.close()
      return true
    } catch (error) {
      const message = outOfSpace(error) ? 'This device has no room left.' : errorMessage(error)
      if (this.take === take) this.show({ phase: 'failed', error: message, kept: true })
      return false
    }
  }

  private placed(take: Take) {
    return (this.take === take && this.follow?.()) || take.place
  }

  private close() {
    this.take = undefined
    this.emit({ recording: undefined })
  }

  /** Tries again after a failure: to save the sound that is there, or to record. */
  retry = () => {
    const { recording } = this.state
    if (recording?.phase !== 'failed') return
    if (recording.kept && this.take) {
      this.show({ phase: 'saving', error: undefined })
      void this.save(this.take)
    } else void this.record(recording.note, this.follow?.() ?? recording.place)
  }

  /** The sound that could not be saved, as a file for the owner. */
  async download() {
    if (!this.take) return
    const { blob, ext } = await finished(await this.takes.sound(this.take))
    return { name: `${this.take.name}.${ext}`, blob }
  }

  /** Throws the recording away, with a way back. */
  cancel = () => {
    const { take, recorder } = this
    if (!take) return this.close()
    const place = this.placed(take)
    const seconds = recorder?.seconds() ?? 0
    const kept = this.state.recording?.kept
    take.discarded = true
    recorder?.stop()
    this.recorder = undefined
    this.close()
    if (!kept && !seconds) {
      void this.takes.forget(take.id).catch(() => undefined)
      return
    }
    // Stored first: a page that is closed now must not bring it back.
    void this.takes.keep(take).catch(() => undefined)
    this.around.notify('Recording discarded', () => {
      Object.assign(take, { discarded: undefined, place })
      void this.takes.keep(take).then(() => this.save(take))
    })
  }

  /** Puts a recording that the owner made with another app at the place of the recorder. */
  async use(file: File) {
    const { recording } = this.state
    if (recording?.phase !== 'failed') return
    this.show({ phase: 'saving', error: undefined })
    try {
      if (!soundFormat(file.name)) throw new Error('Choose an MP3, M4A, AAC, WAV, OGG or FLAC file.')
      await this.attach(file, recording.note, this.follow?.() ?? recording.place)
      this.close()
    } catch (error) {
      this.show({ phase: 'failed', error: errorMessage(error) })
    }
  }

  /** The note of the recorder is open: where it is in there, and how to scroll to it. */
  followWith(place: () => Place, show: () => void) {
    this.follow = place
    this.showRecorder = show
    return () => {
      if (this.follow !== place) return
      const last = place()
      this.follow = this.showRecorder = undefined
      this.show({ place: last })
      this.see(false)
      const { take } = this
      if (!take || take.discarded) return
      take.place = last
      if (this.recorder?.phase !== 'starting') void this.takes.keep(take).catch(() => undefined)
    }
  }

  /** Scrolls to the recorder, if its note is open. */
  reveal = () => this.showRecorder?.()

  /** Tells whether the recorder is on the screen. */
  see = (visible: boolean) => {
    if (visible !== this.state.visible) this.emit({ visible })
  }

  // What broke off the last time becomes a recording like any other.
  private async recover() {
    await this.load()
    const left = await this.takes.left()
    let saved = 0
    for (const take of left) if (await this.save(take)) saved++
    if (saved)
      this.around.notify(
        saved === 1 ? 'A recording that broke off is saved in its note.' : `${saved} recordings are saved.`,
      )
    this.plan(0)
  }

  // ————— After the recording

  private async attach(file: File, note: string, place: Place) {
    const { vault, session, transcribes } = this.around
    const path = vault.entries.find((entry) => entry.id === note)?.path ?? ''
    const entry = await vault.upload(file, attachmentFolder(session.assets, path))
    this.made.set(entry.id, entry)
    const job: Job = { asset: entry.id, note, place, wanted: transcribes, words: '', until: 0 }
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

  get transcribes() {
    return this.around.transcribes
  }

  private entry(id: string): Entry | undefined {
    const entry = this.file(id)
    return entry?.deleted ? undefined : entry
  }
  private file(id: string) {
    return this.around.vault.entries.find((entry) => entry.id === id) ?? this.made.get(id)
  }

  private async load() {
    const { session } = this.around
    if (session.trusted) this.jobs = (await getPrivate<Job[]>(session, jobsKey)) ?? []
    this.emit()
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
      this.emit()
    }
    return this.inTurn('list', write)
  }

  private set(asset: string, change: Partial<Job>) {
    return this.change((jobs) => jobs.map((job) => (job.asset === asset ? { ...job, ...change } : job)))
  }

  // Goes through the jobs soon.
  private plan(delay: number) {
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
        await this.change((jobs) => jobs.filter(({ asset }) => asset !== job.asset))
        continue
      }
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
  private async link({ asset, note }: Job, place: Place) {
    const added = await this.around.add(note, ({ text, path }) => {
      const file = this.entry(asset)!.path
      const label = basename(file)
        .replace(/\.[^.]+$/, '')
        .replace(/[[\]\\]/g, '\\$&')
      return addSound(text, place, `![${label}](${relative(path, file)})`)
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
    this.emit()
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
      await this.set(asset, { error: errorMessage(error), ...(job.until === Infinity && { until: 0 }) })
      job.error = errorMessage(error)
      return true
    } finally {
      this.running = undefined
      this.emit()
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
      this.emit()
      this.around.notify(
        `The recording is no longer in a note. Its text waits in ${basename(this.entry(asset)!.path)}.`,
      )
    }
  }
}

/** The recording that is being made. The component renders again with every change. */
export const useVoice = (voice: VoiceNotes) => useSyncExternalStore(voice.subscribe, voice.snapshot)

/** For example "Recording 2026-12-24 09.30". A colon can't be in the name of a file. */
export function recordingName(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-')
  return `Recording ${day} ${two(date.getHours())}.${two(date.getMinutes())}`
}
