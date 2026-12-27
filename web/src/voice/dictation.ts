import { useEffect, useEffectEvent, useSyncExternalStore } from 'react'
import { transcribe } from '../api'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'
import type { Meter } from './Levels'
import { join } from './placing'
import { microphoneBusy, otherRecording, Recorder } from './recorder'
import { finished, pieces } from './sound'

/** How far the words for a field are. */
export interface Speech {
  phase: 'starting' | 'recording' | 'working' | 'failed'
  /** Nothing comes from the microphone. */
  silent?: boolean
  error?: string
  /** It tries once more to get the words. */
  again?: boolean
}

/** Gets the words, and whether the owner has already sent them. */
type Receive = (words: string, send: boolean) => void

interface Take {
  speech: Speech
  chunks: ArrayBuffer[]
  type: string
  recorder?: Recorder
  /** Sends the words as soon as they are there. */
  send: boolean
  /** Keeps the words when the field is not on the page. */
  keep: (words: string) => void
  // What it has already got from the provider, up to a second of the sound.
  words: string
  until: number
  life: AbortController
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

// Two hours of speech.
const limit = 64 * 1024 ** 2

/**
 * Speech for the fields of the assistant. Only its words are kept: the sound is in memory
 * until they are there. Each field has its own take, but only one can record.
 */
export class Dictation implements Meter {
  private takes = new Map<string, Take>()
  private fields = new Map<string, Receive>()
  private listeners = new Set<() => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  private emit() {
    for (const listener of this.listeners) listener()
    // Without its page the sound is gone.
    if ([...this.takes.values()].some((take) => take.recorder || take.chunks.length))
      window.addEventListener('beforeunload', warn)
    else window.removeEventListener('beforeunload', warn)
  }

  /** What a field shows. */
  at = (field: string) => this.takes.get(field)?.speech
  /** Whether something was said into a field that is not text yet. */
  holds = (field: string) => {
    const take = this.takes.get(field)
    if (take?.speech.phase === 'failed') return !!take.chunks.length
    return !!take && take.speech.phase !== 'starting'
  }

  private get recorder() {
    for (const { recorder } of this.takes.values()) if (recorder) return recorder
  }
  level = () => this.recorder?.level() ?? 0
  seconds = () => this.recorder?.seconds() ?? 0
  live = () => this.recorder?.phase === 'recording'

  private show(take: Take, speech: Speech) {
    take.speech = speech
    this.emit()
  }

  /** Listens for a field. Call it in the click, or Safari shows no level. */
  start = async (field: string, keep: Take['keep']) => {
    if (microphoneBusy()) return notify(otherRecording)
    const take: Take = {
      speech: { phase: 'starting' },
      chunks: [],
      type: '',
      send: false,
      keep,
      words: '',
      until: 0,
      life: new AbortController(),
    }
    const append = async (_: string, index: number, chunk: ArrayBuffer) => void (take.chunks[index] = chunk)
    const recorder = new Recorder(field, { append }, limit, {
      changed: () => {
        if (take.recorder && recorder.phase !== 'ended')
          this.show(take, { phase: 'recording', silent: recorder.silent })
      },
      ended: (reason) => {
        take.recorder = undefined
        take.type = recorder.type
        if (take.life.signal.aborted) return
        if (reason) notify(reason)
        void this.listen(field, take)
      },
    })
    take.recorder = recorder
    this.takes.set(field, take)
    this.emit()
    try {
      await recorder.start()
    } catch (error) {
      if (!take.recorder) return
      recorder.stop()
      take.recorder = undefined
      this.show(take, { phase: 'failed', error: errorMessage(error) })
    }
  }

  /** Ends the recording and gets its words. */
  stop = (field: string, send = false) => {
    const take = this.takes.get(field)
    if (take?.speech.phase === 'starting') return this.cancel(field)
    if (take?.speech.phase !== 'recording') return
    take.send = send
    this.show(take, { phase: 'working' })
    take.recorder?.stop()
  }

  /** Throws everything away. */
  cancel = (field: string) => {
    const take = this.takes.get(field)
    if (!take) return
    take.life.abort()
    const { recorder } = take
    take.recorder = undefined
    recorder?.stop()
    this.takes.delete(field)
    this.emit()
  }

  /** Tries again: to get the words of the sound that is there, or to record. */
  retry = (field: string) => {
    const take = this.takes.get(field)
    if (take?.speech.phase !== 'failed') return
    if (take.chunks.length) void this.listen(field, take, true)
    else void this.start(field, take.keep)
  }

  // Gets the words, piece by piece, and hands them to the field.
  private async listen(field: string, take: Take, again = false) {
    const { signal } = take.life
    this.show(take, { phase: 'working', again })
    try {
      const { blob, ext } = await finished(new Blob(take.chunks, { type: take.type }))
      if (!blob.size) throw new Error('No sound came from the microphone.')
      for await (const { file, until } of pieces(blob, ext, take.until)) {
        signal.throwIfAborted()
        take.words = join(take.words, await transcribe(file, signal))
        take.until = until
      }
      signal.throwIfAborted()
      if (!take.words) {
        // The same sound would give the same answer.
        take.chunks = []
        take.until = 0
        throw new Error('Nobody was heard.')
      }
    } catch (error) {
      if (!signal.aborted) this.show(take, { phase: 'failed', error: errorMessage(error) })
      return
    }
    this.takes.delete(field)
    this.emit()
    const receive = this.fields.get(field)
    if (receive) receive(take.words, take.send)
    else take.keep(take.words)
  }

  /** A field is on the page. When it goes, what was said until then still counts. */
  attach = (field: string, receive: Receive) => {
    this.fields.set(field, receive)
    return () => {
      if (this.fields.get(field) !== receive) return
      this.fields.delete(field)
      this.stop(field)
    }
  }

  close = () => {
    for (const field of [...this.takes.keys()]) this.cancel(field)
  }
}

/** The speech for a field on the page, and what to do with its words. */
export function useDictation(dictation: Dictation, field: string, receive: Receive) {
  const put = useEffectEvent(receive)
  useEffect(() => dictation.attach(field, (words, send) => put(words, send)), [dictation, field])
  return useSyncExternalStore(dictation.subscribe, () => dictation.at(field))
}
