import { BufferTarget, EncodedAudioPacketSource, EncodedPacket, Output, WebMOutputFormat } from 'mediabunny'
import { expect, it, vi } from 'vitest'
import { finished, pieces, quietest, soundFormat, type Piece } from './sound'

const rate = 1000

/** A WAV file with a sample for each number. */
function wav(samples: Int16Array) {
  const view = new DataView(new ArrayBuffer(44))
  const text = (at: number, value: string) =>
    new TextEncoder().encode(value).forEach((byte, i) => view.setUint8(at + i, byte))
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples.byteLength, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, samples.byteLength, true)
  return new Blob([view, samples.slice()], { type: 'audio/wav' })
}
const counting = (seconds: number) => Int16Array.from({ length: seconds * rate }, (_, i) => i % 30_000)

async function samplesOf(file: Blob) {
  const buffer = await file.arrayBuffer()
  const at = new TextDecoder('latin1').decode(buffer.slice(0, 200)).indexOf('data')
  const size = new DataView(buffer).getUint32(at + 4, true)
  return new Int16Array(buffer.slice(at + 8, at + 8 + size))
}

async function all(blob: Blob, from?: number, pause = async () => 15 as number | undefined) {
  const found: Piece[] = []
  for await (const piece of pieces(blob, 'wav', from, pause)) found.push(piece)
  return found
}

/** What a browser records: a WebM file with packets of 20 ms, and no length. */
async function webm(seconds: number) {
  const target = new BufferTarget()
  const output = new Output({ format: new WebMOutputFormat({ appendOnly: true }), target })
  const source = new EncodedAudioPacketSource('opus')
  output.addAudioTrack(source)
  await output.start()
  // "OpusHead", version 1, one channel, nothing to skip, 48,000 Hz.
  const description = new Uint8Array([
    79, 112, 117, 115, 72, 101, 97, 100, 1, 1, 0, 0, 128, 187, 0, 0, 0, 0, 0,
  ])
  const decoderConfig = { codec: 'opus', numberOfChannels: 1, sampleRate: 48_000, description }
  for (let i = 0; i < seconds * 50; i++) {
    // The first byte says "20 ms of speech, one frame".
    const data = Uint8Array.from({ length: 40 }, (_, j) => (j ? (i * j) % 251 : 0x78))
    await source.add(new EncodedPacket(data, 'key', i / 50, 0.02), { decoderConfig })
  }
  await output.finalize()
  return new Blob([target.buffer!], { type: 'audio/webm;codecs=opus' })
}

it('knows what a file is sent as', () => {
  expect(['a.MP3', 'b/c.oga', 'd.opus', 'e.m4a'].map(soundFormat)).toEqual(['mp3', 'ogg', 'ogg', 'm4a'])
  expect(soundFormat('a.webm')).toBeFalsy()
  expect(soundFormat('mp3')).toBeFalsy()
})

it('sends a short recording as it is, without its name', async () => {
  const blob = wav(counting(3))
  const [piece, ...others] = await all(blob)
  expect(others).toEqual([])
  expect(piece).toMatchObject({ until: Infinity, last: true, progress: 1 })
  expect(piece.file.name).toBe('audio.wav')
  expect(new Uint8Array(await piece.file.arrayBuffer())).toEqual(new Uint8Array(await blob.arrayBuffer()))
})

it('cuts a long one at pauses and loses nothing', async () => {
  const samples = counting(25 * 60)
  const found = await all(wav(samples))
  // Ten minutes, less the five seconds back to the pause. The other two share the rest.
  expect(found.map((piece) => Math.round(piece.until))).toEqual([595, 1043, 1500])
  expect(found.map(({ last }) => last)).toEqual([false, false, true])
  expect(found[0].progress).toBeCloseTo(595 / 1500, 2)
  const parts = await Promise.all(found.map(({ file }) => samplesOf(file)))
  const joined = new Int16Array(parts.flatMap((part) => [...part]))
  expect(joined.length).toBe(samples.length)
  expect(joined.findIndex((sample, i) => sample !== samples[i])).toBe(-1)
})

it('goes on after the pieces that were sent before', async () => {
  const blob = wav(counting(25 * 60))
  const [, second, third] = await all(blob)
  const rest = await all(blob, 595)
  expect(rest.map(({ until }) => until)).toEqual([second.until, third.until])
})

it('cuts without a pause if it can’t look for one', async () => {
  const pause = vi.fn(async () => {
    throw new Error('no decoder')
  })
  const found = await all(wav(counting(15 * 60)), 0, pause)
  expect(pause).toHaveBeenCalledOnce()
  expect(found.map(({ until }) => Math.round(until))).toEqual([450, 900])
})

it('finds the quietest moment, and the last of several', () => {
  const samples = new Float32Array(20 * rate).fill(0.5)
  expect(quietest(samples.fill(0, 4000, 4500), rate)).toBeCloseTo(4.3, 0)
  expect(quietest(samples.fill(0, 12_000, 12_500), rate)).toBeCloseTo(12.3, 0)
  expect(quietest(new Float32Array(10), rate)).toBeUndefined()
})

it('makes a file with a length out of what a browser records', async () => {
  const made = await finished(await webm(4))
  expect(made).toMatchObject({ ext: 'ogg' })
  expect(made.seconds).toBeCloseTo(4, 1)
  expect(await made.blob.slice(0, 4).text()).toBe('OggS')
})

it('keeps what there is of a recording that broke off', async () => {
  const recorded = await webm(10)
  const made = await finished(recorded.slice(0, recorded.size * 0.6, recorded.type))
  expect(made.ext).toBe('ogg')
  expect(made.seconds).toBeGreaterThan(4)
  expect(made.seconds).toBeLessThan(7)
})

it('leaves alone what it can’t read', async () => {
  const blob = new Blob(['nothing'], { type: 'audio/mp4;codecs=mp4a.40.2' })
  expect(await finished(blob)).toEqual({ blob, ext: 'm4a' })
  expect(await all(blob)).toMatchObject([{ last: true }])
})

it('says what to do when the code for sound does not download', async () => {
  vi.resetModules()
  vi.doMock('./media', () => {
    throw new TypeError('Failed to fetch dynamically imported module: https://notes.example/media.js')
  })
  const { finished } = await import('./sound')
  await expect(finished(new Blob(['sound']))).rejects.toThrow(/^Could not load this part of Folio/)
  vi.doUnmock('./media')
})
