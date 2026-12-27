import { useSyncExternalStore } from 'react'
import { errorMessage, outOfSpace } from '../lib/errors'
import type { Place } from './placing'
import type { Meter } from './Levels'
import { microphoneBusy, otherRecording, Recorder } from './recorder'
import { finished, soundFormat, soundLength } from './sound'
import { Takes, type Take } from './takes'
import { VoiceJobs, type Surroundings, type Transcription } from './voiceJobs'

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

/** Why a recording is not in its note, and whether its sound is still on the device. */
interface Failure {
  error: string
  kept?: boolean
}

export interface VoiceState {
  recording?: Recording
  /** The recorder is on the screen. */
  visible: boolean
}

/**
 * Voice notes of one workspace: the recording that is being made, and in `jobs` what still
 * has to happen with earlier ones. It knows nothing about the page and goes on while the
 * owner looks at other notes.
 */
export class VoiceNotes implements Meter {
  private listeners = new Set<() => void>()
  private state: VoiceState = { visible: false }
  private readonly jobs = new VoiceJobs(() => this.emit())
  private around!: Surroundings
  private takes!: Takes
  private recorder?: Recorder
  private take?: Take
  // Where the recorder is now, as long as its note is open.
  private follow?: () => Place
  private showRecorder?: () => void
  private opened!: () => void
  /** Until then nobody can tell where a note is, or whether it is still there. */
  private readonly filesKnown = new Promise<void>((resolve) => (this.opened = resolve))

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
    this.around = around
    this.takes ??= new Takes(around.session)
    this.jobs.update(around)
    if (!around.vault.loading) this.opened()
  }

  start = () => {
    const life = new AbortController()
    const { signal } = life
    const save = () => this.recorder?.save()
    window.addEventListener('pagehide', save, { signal })
    window.addEventListener('beforeunload', this.warn, { signal })
    document.addEventListener('visibilitychange', () => document.hidden && save(), { signal })
    const end = this.jobs.start()
    void this.recover().catch(() => undefined)
    return () => {
      life.abort()
      end()
      this.recorder?.stop()
    }
  }

  // A device that is trusted would still save the recording at the next start of Folio. On
  // any other one its sound is gone with the page, also while it is made into a file.
  private warn = (event: BeforeUnloadEvent) => {
    if (!this.busy && this.state.recording?.phase !== 'saving') return
    event.preventDefault()
    event.returnValue = true
  }

  /** Whether a recording would be lost or cut off by leaving now. */
  get busy() {
    return !!this.recorder || !!this.state.recording?.kept
  }

  /**
   * Whether a recording on this device is not a file yet. Other than `busy`, it also
   * knows those of other tabs, and those that wait for the next start of Folio.
   */
  unsaved = () => this.takes.unsaved()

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
  live = () => this.recorder?.phase === 'recording'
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
    const failure = await this.save(take, reason)
    if (!failure && reason) this.around.notify(`${reason} What was recorded until then is in the note.`)
  }

  // Makes a file of what is on the device and puts it into the note. Gives what went wrong,
  // and shows it if the recorder is still the one of this recording.
  private async save(take: Take, reason?: string): Promise<Failure | undefined> {
    let failure: Failure | undefined
    try {
      const sound = await this.takes.sound(take)
      if (sound.size) {
        const { blob, ext, seconds } = await finished(sound)
        const file = new File([blob], `${take.name}.${ext}`, { type: blob.type })
        await this.jobs.attach(file, take.note, this.placed(take), seconds)
      } else failure = { error: reason ?? 'No sound came from the microphone.' }
      await this.takes.forget(take.id)
    } catch (error) {
      failure = {
        error: outOfSpace(error) ? 'This device has no room left.' : errorMessage(error),
        kept: true,
      }
    }
    if (this.take !== take) return failure
    if (failure) this.show({ phase: 'failed', ...failure })
    else this.close()
    return failure
  }

  // A recording without a recorder could not be saved: one that was thrown away and taken
  // back, or one that broke off. The recorder comes back for it, with the ways to keep the
  // sound, unless another recording has its place.
  private offer(take: Take, failure: Failure) {
    if (!failure.kept) return this.around.notify(failure.error)
    if (this.take || this.state.recording)
      return this.around.notify(
        `A recording could not be saved: ${failure.error} It stays on this device, and Folio tries again when it opens the next time.`,
      )
    this.take = take
    const { id, note, place } = take
    this.emit({ recording: { id, note, place, phase: 'failed', ...failure }, visible: true })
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
    } else if (microphoneBusy()) this.around.notify(otherRecording)
    else void this.record(recording.note, this.follow?.() ?? recording.place)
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
      void this.takes
        .keep(take)
        .then(() => this.save(take))
        .catch((error: unknown): Failure => ({ error: errorMessage(error), kept: true }))
        .then((failure) => failure && this.offer(take, failure))
    })
  }

  /** Puts a recording that the owner made with another app at the place of the recorder. */
  async use(file: File) {
    const { recording } = this.state
    if (recording?.phase !== 'failed') return
    this.show({ phase: 'saving', error: undefined })
    try {
      if (!soundFormat(file.name)) throw new Error('Choose an MP3, M4A, AAC, WAV, OGG or FLAC file.')
      const seconds = await soundLength(file)
      await this.jobs.attach(file, recording.note, this.follow?.() ?? recording.place, seconds)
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

  /** Asks for the words of a recording in a note. */
  transcribe = (asset: string, note: string) => this.jobs.transcribe(asset, note)
  /** The owner does not need the words, or doesn't want to wait for them. */
  dismiss = (asset: string) => this.jobs.dismiss(asset)
  /** What to show at a recording. */
  transcription = (asset: string) => this.jobs.transcription(asset)
  get transcribes() {
    return this.around.transcribes
  }

  // What broke off the last time becomes a recording like any other.
  private async recover() {
    await this.jobs.load()
    await this.filesKnown
    const left = await this.takes.left()
    let saved = 0
    for (const take of left) {
      const failure = await this.save(take)
      if (failure?.kept) this.offer(take, failure)
      else if (!failure) saved++
    }
    if (saved)
      this.around.notify(
        saved === 1 ? 'A recording that broke off is saved in its note.' : `${saved} recordings are saved.`,
      )
    this.jobs.plan(0)
  }
}

/** The recording that is being made. The component renders again with every change. */
export const useVoice = (voice: VoiceNotes) => useSyncExternalStore(voice.subscribe, voice.snapshot)

/** What to show at a recording. The component renders again when that changes. */
export function useTranscription(voice: VoiceNotes, asset: string): Transcription | undefined {
  const now = useSyncExternalStore(voice.subscribe, () => JSON.stringify(voice.transcription(asset)))
  return now && JSON.parse(now)
}

/** For example "Recording 2026-12-24 09.30". A colon can't be in the name of a file. */
export function recordingName(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0')
  const day = [date.getFullYear(), two(date.getMonth() + 1), two(date.getDate())].join('-')
  return `Recording ${day} ${two(date.getHours())}.${two(date.getMinutes())}`
}

/** When a recording was made, from the name of its file, or else that name. */
export function recordedAt(name: string) {
  const [, day, hours, minutes] = /^Recording (\d{4}-\d\d-\d\d) (\d\d)\.(\d\d)/.exec(name) ?? []
  const at = new Date(`${day}T${hours}:${minutes}`)
  if (Number.isNaN(at.getTime())) return name.replace(/\.[^.]+$/, '')
  return at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}
