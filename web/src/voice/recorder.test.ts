import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Recorder, recordingType } from './recorder'

/** The browser's MediaRecorder, driven by a test. */
class FakeMedia {
  static supported = ['audio/webm;codecs=opus']
  static isTypeSupported = (type: string) => FakeMedia.supported.includes(type)
  static last: FakeMedia
  state = 'inactive'
  mimeType: string
  ondataavailable?: (event: { data: Blob }) => void
  onstop?: () => void
  onerror?: () => void
  requestData = vi.fn()
  constructor(_: unknown, options: { mimeType?: string }) {
    this.mimeType = options.mimeType ?? ''
    FakeMedia.last = this
  }
  start() {
    this.state = 'recording'
  }
  pause() {
    this.state = 'paused'
  }
  resume() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
  }
  /** Sound that comes in. */
  give(text = 'sound') {
    this.ondataavailable?.({ data: new Blob([text]) })
  }
}

const track = {
  muted: false,
  stop: vi.fn(),
  onended: undefined as (() => void) | undefined,
}
const release = vi.fn(async () => undefined)
const wake = vi.fn(async () => ({ release }))
let microphone: () => Promise<object>
const page = Object.assign(new EventTarget(), { hidden: false })

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  FakeMedia.supported = ['audio/webm;codecs=opus']
  page.hidden = false
  microphone = async () => ({ getAudioTracks: () => [track], getTracks: () => [track] })
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('MediaRecorder', FakeMedia)
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: () => microphone() },
    wakeLock: { request: wake },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function start(limit = 1e6) {
  const append = vi.fn(async (_id: string, _index: number, _chunk: ArrayBuffer) => {})
  const events = { changed: vi.fn(), ended: vi.fn() }
  const recorder = new Recorder('one', { append }, limit, events)
  await recorder.start()
  return { recorder, append, events, media: FakeMedia.last }
}
/** A second of sound, as the browser gives it. */
const second = async (media: FakeMedia) => {
  await vi.advanceTimersByTimeAsync(1000)
  media.give()
  await vi.advanceTimersByTimeAsync(0)
}

it('records what plays everywhere, or else what the browser has', () => {
  expect(recordingType()).toBe('audio/webm;codecs=opus')
  FakeMedia.supported.push('audio/mp4')
  expect(recordingType()).toBe('audio/mp4')
  FakeMedia.supported = []
  expect(recordingType()).toBe('')
  vi.stubGlobal('MediaRecorder', undefined)
  expect(recordingType()).toBeUndefined()
})

it('stores each second as it comes in, and the last one before it ends', async () => {
  const { recorder, append, events, media } = await start()
  expect(recorder.phase).toBe('recording')
  expect(wake).toHaveBeenCalledWith('screen')
  await second(media)
  await second(media)
  expect(append.mock.calls.map(([id, index]) => [id, index])).toEqual([
    ['one', 0],
    ['one', 1],
  ])
  recorder.stop()
  media.give('rest')
  media.onstop!()
  await vi.advanceTimersByTimeAsync(0)
  expect(append).toHaveBeenCalledTimes(3)
  expect(events.ended).toHaveBeenCalledExactlyOnceWith(undefined)
  expect(track.stop).toHaveBeenCalled()
  expect(release).toHaveBeenCalled()
})

it('does not count the time of a pause', async () => {
  const { recorder, media } = await start()
  await second(media)
  recorder.pause()
  expect(media.requestData).toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(recorder.phase).toBe('paused')
  expect(recorder.seconds()).toBeCloseTo(1, 1)
  recorder.resume()
  await second(media)
  expect(recorder.seconds()).toBeCloseTo(2, 1)
})

it('ends when no sound arrives, instead of going on for nothing', async () => {
  const { events } = await start()
  await vi.advanceTimersByTimeAsync(15_000)
  expect(events.ended).toHaveBeenCalledExactlyOnceWith('No sound came from the microphone.')
})

it('tells when the microphone stops in the middle, and gives a hidden page its time', async () => {
  const { events, media } = await start()
  await second(media)
  page.hidden = true
  await vi.advanceTimersByTimeAsync(60_000)
  expect(events.ended).not.toHaveBeenCalled()
  page.hidden = false
  await vi.advanceTimersByTimeAsync(15_000)
  expect(events.ended).toHaveBeenCalledExactlyOnceWith('The microphone stopped.')
})

it('ends with a reason when the permission or the room on the device is gone', async () => {
  const first = await start()
  await second(first.media)
  track.onended!()
  await vi.advanceTimersByTimeAsync(3000)
  expect(first.events.ended).toHaveBeenCalledExactlyOnceWith('The microphone was turned off.')

  const full = await start()
  full.append.mockRejectedValue(new DOMException('', 'QuotaExceededError'))
  await second(full.media)
  await vi.advanceTimersByTimeAsync(3000)
  expect(full.events.ended).toHaveBeenCalledExactlyOnceWith('This device has no more room for the recording.')

  const long = await start(4)
  await second(long.media)
  await vi.advanceTimersByTimeAsync(3000)
  expect(long.events.ended).toHaveBeenCalledExactlyOnceWith('The recording is as large as a file may be.')
})

it('says why it can’t start', async () => {
  const refuse = (name: string) => {
    microphone = async () => {
      throw new DOMException('', name)
    }
  }
  refuse('NotAllowedError')
  await expect(start()).rejects.toThrow('Folio may not use the microphone.')
  refuse('NotFoundError')
  await expect(start()).rejects.toThrow('There is no microphone.')
  refuse('NotReadableError')
  await expect(start()).rejects.toThrow('Another app may be using it.')
  vi.stubGlobal('MediaRecorder', undefined)
  await expect(start()).rejects.toThrow('This browser can’t record sound.')
  vi.stubGlobal('isSecureContext', false)
  await expect(start()).rejects.toThrow('HTTPS')
})

it('turns off a microphone that was allowed after it was cancelled', async () => {
  let allow!: () => void
  const allowed = new Promise<void>((resolve) => (allow = resolve))
  const ready = microphone
  microphone = async () => {
    await allowed
    return ready()
  }
  const recorder = new Recorder('one', { append: vi.fn() }, 1e6, { changed: vi.fn(), ended: vi.fn() })
  const starting = recorder.start()
  recorder.stop()
  allow()
  await starting
  expect(track.stop).toHaveBeenCalled()
  expect(recorder.phase).toBe('ended')
})
