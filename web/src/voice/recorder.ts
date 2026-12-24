import type { Takes } from './takes'

// What a browser may record, best first. M4A plays everywhere, also on old phones.
// Safari has that, and others at least Opus.
const types = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus']

/** The kind of recording that this browser makes, or nothing if it can't record. */
export function recordingType() {
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return
  return types.find((type) => MediaRecorder.isTypeSupported(type)) ?? ''
}

// Plenty for speech, and half a megabyte a minute.
const bitrate = 64_000
// How often the sound goes to the device's storage, in milliseconds.
const slice = 1000
// Without sound for this long, the browser has lost the microphone without saying so.
const patience = 8000

export type Phase = 'starting' | 'recording' | 'paused' | 'ended'

interface Events {
  changed: () => void
  /** No more sound comes, because somebody stopped it or for a reason to tell. */
  ended: (reason?: string) => void
}

// The one that has the microphone.
let current: Recorder | undefined
/** Whether something records already. Two at once would get the same words. */
export const microphoneBusy = () => !!current && current.phase !== 'ended'
export const otherRecording = 'Another recording is going on. Stop it first.'

/** Records the microphone into the storage of the device. */
export class Recorder {
  phase: Phase = 'starting'
  /** The microphone is on, but nothing comes from it. */
  silent = false
  /** What the browser records, once it does. */
  type = ''
  private media?: MediaRecorder
  private stream?: MediaStream
  private context?: AudioContext
  private analyser?: AnalyserNode
  private samples = new Float32Array(1024)
  private sleep?: () => void
  private timer = 0
  private stored: Promise<void> = Promise.resolve()
  private chunks = 0
  private bytes = 0
  private reason?: string
  // The length so far, up to the last sound that came in.
  private time = 0
  private last = 0
  // When there was last a sign of life.
  private heard = 0
  private zeros = 0

  constructor(
    private readonly id: string,
    private readonly takes: Pick<Takes, 'append'>,
    private readonly limit: number,
    private readonly events: Events,
  ) {}

  /** Asks for the microphone. Call it in the click, or Safari shows no level. */
  async start() {
    const type = recordingType()
    if (type === undefined)
      throw new Error(
        isSecureContext ? 'This browser can’t record sound.' : 'A browser only records on a site with HTTPS.',
      )
    // oxlint-disable-next-line typescript/no-this-alias
    current = this
    this.meter()
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } })
      this.stream = stream
      // It was cancelled in the meantime.
      if (this.phase === 'ended') return this.close()
      const media = new MediaRecorder(stream, {
        ...(type && { mimeType: type }),
        audioBitsPerSecond: bitrate,
      })
      this.media = media
      this.type = media.mimeType || type
      media.ondataavailable = ({ data }) => this.take(data)
      media.onerror = () => this.stop('The browser stopped the recording.')
      media.onstop = () => void this.finish()
      const [track] = stream.getAudioTracks()
      track.onmute = track.onunmute = this.check
      track.onended = () => this.stop('The microphone was turned off.')
      media.start(slice)
      this.listen(stream)
    } catch (error) {
      this.close()
      throw new Error(refusal(error), { cause: error })
    }
    this.sleep = keepAwake()
    this.last = this.heard = performance.now()
    this.timer = window.setInterval(this.check, 1000)
    this.phase = 'recording'
    this.events.changed()
  }

  // Without these two, only the level is missing.
  private meter() {
    try {
      this.context = new AudioContext()
    } catch {
      // This browser has no more of them to give.
    }
  }
  private listen(stream: MediaStream) {
    try {
      const analyser = this.context?.createAnalyser()
      if (!analyser) return
      analyser.fftSize = this.samples.length
      this.context!.createMediaStreamSource(stream).connect(analyser)
      this.analyser = analyser
    } catch {
      // The microphone has another rate than the context.
    }
  }

  private take(data: Blob) {
    if (!data.size) return
    const now = performance.now()
    if (this.phase === 'recording') this.time += Math.min(now - this.last, 5 * slice)
    this.last = this.heard = now
    this.bytes += data.size
    const index = this.chunks++
    this.stored = this.stored
      .then(async () => this.takes.append(this.id, index, await data.arrayBuffer()))
      .catch(() => this.stop('This device has no more room for the recording.'))
    if (this.bytes > this.limit) this.stop('The recording is as large as a file may be.')
  }

  private check = () => {
    const track = this.stream?.getAudioTracks()[0]
    // A phone may let a page in the background sleep. It gets its time once it is back.
    if (this.phase !== 'recording' || !track || document.hidden) {
      this.heard = performance.now()
      return
    }
    if (performance.now() - this.heard > patience)
      return this.stop(this.chunks ? 'The microphone stopped.' : 'No sound came from the microphone.')
    // Even a quiet room is never exactly nothing.
    const measured = this.analyser && this.context?.state === 'running'
    this.zeros = measured && !this.peak() ? this.zeros + 1 : 0
    const silent = track.muted || this.zeros > 3
    if (silent === this.silent) return
    this.silent = silent
    this.events.changed()
  }

  private peak() {
    this.analyser?.getFloatTimeDomainData(this.samples)
    let peak = 0
    for (const sample of this.samples) peak = Math.max(peak, Math.abs(sample))
    return peak
  }

  /** How loud it is now, from 0 to 1. */
  level() {
    if (this.phase !== 'recording') return 0
    const peak = this.peak()
    // Ears hear steps, not amounts: from a quiet room to somebody close by.
    return peak ? Math.min(1, Math.max(0, 1 + Math.log10(peak) / 2.2)) : 0
  }

  seconds() {
    const since = this.phase === 'recording' ? Math.min(performance.now() - this.last, 2 * slice) : 0
    return (this.time + since) / 1000
  }

  pause() {
    if (this.phase !== 'recording') return
    // What came since the last slice.
    this.media!.requestData()
    this.time = this.seconds() * 1000
    this.media!.pause()
    this.phase = 'paused'
    this.silent = false
    this.sleep?.()
    this.events.changed()
  }

  resume() {
    if (this.phase !== 'paused') return
    this.media!.resume()
    this.last = this.heard = performance.now()
    this.phase = 'recording'
    this.sleep = keepAwake()
    this.events.changed()
  }

  /** The page may be gone soon. */
  save() {
    if (this.media?.state === 'recording') this.media.requestData()
  }

  stop(reason?: string) {
    if (this.phase === 'ended') return
    const started = this.phase !== 'starting'
    this.time = this.seconds() * 1000
    this.phase = 'ended'
    this.reason = reason
    if (!started) return this.close()
    // The last sound comes before the end. A browser that lost the microphone may not
    // say anything more.
    clearInterval(this.timer)
    this.timer = window.setTimeout(() => void this.finish(), 3000)
    if (this.media!.state !== 'inactive') this.media!.stop()
  }

  private finished = false
  private async finish() {
    if (this.finished) return
    this.finished = true
    // The browser can also end it by itself.
    this.reason ??= this.phase === 'ended' ? undefined : 'The browser ended the recording.'
    this.phase = 'ended'
    this.close()
    await this.stored
    this.events.ended(this.reason)
  }

  private close() {
    clearInterval(this.timer)
    this.sleep?.()
    for (const track of this.stream?.getTracks() ?? []) {
      track.onended = track.onmute = track.onunmute = null
      track.stop()
    }
    void this.context?.close().catch(() => undefined)
    this.context = undefined
    if (current === this) current = undefined
  }
}

// Why there is no microphone.
function refusal(error: unknown) {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Folio may not use the microphone. Allow it in the settings of your browser or phone.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'There is no microphone.'
  return 'The microphone does not answer. Another app may be using it.'
}

/** Keeps the screen on, because a phone that locks itself ends the recording. */
function keepAwake() {
  let lock: WakeLockSentinel | undefined
  let over = false
  // The browser drops it with every page that is hidden.
  const ask = async () => {
    if (document.hidden || over) return
    lock = await navigator.wakeLock?.request('screen').catch(() => undefined)
    if (over) void lock?.release()
  }
  const show = () => void ask()
  show()
  document.addEventListener('visibilitychange', show)
  return () => {
    over = true
    document.removeEventListener('visibilitychange', show)
    void lock?.release()
  }
}
