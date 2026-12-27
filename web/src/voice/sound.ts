import type { EncodedPacket, Input, InputAudioTrack } from 'mediabunny'
import { loadPart } from '../lib/lazyPart'
import { audioPath } from '../vault/fileTypes'

// What happens to the bytes of a recording. Nothing is encoded again: the parts of
// the sound move from one file to another, which takes a moment even for an hour.

// It reads and writes the files. Only recordings and transcripts need it.
const media = () => loadPart(import('./media'))

/** What a sound is sent as, by its extension: other endings mean the same. */
export function soundFormat(path: string) {
  const type = audioPath.exec(path)?.[1].toLowerCase()
  return type && ({ oga: 'ogg', opus: 'ogg' }[type] ?? type)
}

// The longest piece that is sent at once, in seconds and bytes. Providers stop after
// a minute of work or 25 MB, and a piece that fails is all that has to be sent again.
const longest = 10 * 60
const largest = 24 * 1024 ** 2
// How far back from there to look for a pause between two words.
const search = 20

interface Sound {
  input: Input
  track: InputAudioTrack
}

async function read(blob: Blob): Promise<Sound | undefined> {
  const { ADTS, BlobSource, FLAC, Input, MP3, MP4, OGG, QTFF, WAVE, WEBM } = await media()
  const formats = [MP4, QTFF, WEBM, OGG, WAVE, MP3, FLAC, ADTS]
  const input = new Input({ source: new BlobSource(blob), formats })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (track) return { input, track }
  } catch {
    // Not a file that it knows.
  }
  input.dispose()
}

// The kind of file that keeps a sound as it is.
async function container(codec: string) {
  const all = await media()
  if (codec === 'aac') return { type: 'audio/mp4', ext: 'm4a', format: new all.Mp4OutputFormat() }
  if (codec === 'opus' || codec === 'vorbis')
    return { type: 'audio/ogg', ext: 'ogg', format: new all.OggOutputFormat() }
  if (codec === 'mp3') return { type: 'audio/mpeg', ext: 'mp3', format: new all.Mp3OutputFormat() }
  if (codec === 'flac') return { type: 'audio/flac', ext: 'flac', format: new all.FlacOutputFormat() }
  if (/^pcm-(?:s16|s24|s32|f32|u8)$/.test(codec))
    return { type: 'audio/wav', ext: 'wav', format: new all.WavOutputFormat() }
}

// A file with the sound from one second to another.
async function copy({ track }: Sound, from = 0, to = Infinity) {
  const { BufferTarget, EncodedAudioPacketSource, EncodedPacketSink, Output } = await media()
  const [codec, decoderConfig] = await Promise.all([track.getCodec(), track.getDecoderConfig()])
  const kind = codec && (await container(codec))
  if (!kind || !decoderConfig) return
  const target = new BufferTarget()
  const output = new Output({ format: kind.format, target })
  const source = new EncodedAudioPacketSource(codec)
  output.addAudioTrack(source)
  await output.start()
  const sink = new EncodedPacketSink(track)
  let start: number | undefined
  let end = 0
  try {
    let packet: EncodedPacket | null | undefined = from ? await sink.getPacket(from) : undefined
    // The piece before has the one that the cut goes through.
    if (packet && packet.timestamp < from) packet = await sink.getNextPacket(packet)
    packet ??= await sink.getFirstPacket()
    for (; packet && packet.timestamp < to; packet = await sink.getNextPacket(packet)) {
      start ??= packet.timestamp
      const timestamp = packet.timestamp - start
      await source.add(packet.clone({ timestamp }), { decoderConfig })
      end = timestamp + packet.duration
    }
  } catch (error) {
    // The end of a recording that broke off can be cut in two. All before it counts.
    if (!end) throw error
  }
  if (!end) {
    await output.cancel()
    return
  }
  await output.finalize()
  return { blob: new Blob([target.buffer!], { type: kind.type }), ext: kind.ext, seconds: end }
}

/**
 * The file of a recording. A browser writes one that it can't go through or tell the
 * length of, and Chrome's looks like a video. The same sound is put into a file that
 * every player knows. What can't be read stays as it is.
 */
export async function finished(recorded: Blob): Promise<{ blob: Blob; ext: string; seconds?: number }> {
  const sound = await read(recorded)
  try {
    const made = sound && (await copy(sound).catch(() => undefined))
    if (made) return made
  } finally {
    sound?.input.dispose()
  }
  const [, type = ''] = /^audio\/([\w-]+)/.exec(recorded.type) ?? []
  const ext = { mp4: 'm4a', aac: 'aac', mpeg: 'mp3', wav: 'wav' }[type] ?? 'ogg'
  return { blob: recorded, ext }
}

/** How long a sound is, in seconds, if that can be told. */
export async function soundLength(blob: Blob) {
  const sound = await read(blob)
  try {
    return await sound?.track.computeDuration().catch(() => undefined)
  } finally {
    sound?.input.dispose()
  }
}

/** One piece of a long sound. It ends at `until`, in seconds of all that there is. */
export interface Piece {
  file: File
  until: number
  last: boolean
  /** How much of the sound there is up to its end, from 0 to 1. */
  progress: number
}

// Only what the file is goes along, never its name.
const piece = (blob: Blob, ext: string) => new File([blob], `audio.${ext}`, { type: blob.type })

/**
 * A sound in pieces of a size that a provider takes, starting after the ones that
 * were sent before. Each ends in a pause, so that no word is cut in two.
 */
export async function* pieces(
  blob: Blob,
  format: string,
  from = 0,
  pause: (window: Blob) => Promise<number | undefined> = quietMoment,
): AsyncGenerator<Piece> {
  const whole: Piece = { file: piece(blob, format), until: Infinity, last: true, progress: 1 }
  const sound = await read(blob)
  try {
    const seconds = await sound?.track.computeDuration().catch(() => 0)
    if (!sound || !seconds) {
      if (blob.size > largest)
        throw new Error('This recording is too large, and Folio can’t cut it into pieces.')
      yield whole
      return
    }
    // The end is not worth a piece of its own.
    if (!from && blob.size <= largest && seconds <= longest * 1.2) {
      yield whole
      return
    }
    const step = Math.min(longest, (largest / blob.size) * seconds)
    for (let start = from; start < seconds;) {
      const rest = seconds - start
      const last = rest <= step * (step < longest ? 1 : 1.2)
      let end = seconds
      if (!last) {
        // The last two share what is left, so that none is just a word.
        const length = Math.min(step, rest / 2)
        const back = Math.min(search, length / 2)
        end = start + length
        const window = await copy(sound, end - back, end)
        const quiet = window && (await pause(window.blob).catch(() => undefined))
        if (quiet !== undefined) end += quiet - back
      }
      const part = await copy(sound, start, last ? undefined : end)
      if (!part) throw new Error('Folio can’t cut this recording into pieces.')
      yield { file: piece(part.blob, part.ext), until: end, last, progress: end / seconds }
      start = end
    }
  } finally {
    sound?.input.dispose()
  }
}

/** The middle of the quietest third of a second, in seconds. */
export function quietest(samples: Float32Array, rate: number) {
  const size = Math.max(1, Math.round(rate / 30))
  const loud: number[] = []
  for (let at = 0; at + size <= samples.length; at += size) {
    let sum = 0
    for (let i = at; i < at + size; i++) sum += samples[i] ** 2
    loud.push(sum)
  }
  let best = Infinity
  let found: number | undefined
  let sum = 0
  // Of several that are as quiet, the last one makes the longest piece.
  for (let i = 0; i < loud.length; i++) {
    sum += loud[i] - (loud[i - 10] ?? 0)
    if (i < 9 || sum > best) continue
    best = sum
    found = ((i - 4) * size) / rate
  }
  return found
}

async function quietMoment(window: Blob) {
  // Speech is all that counts here, so a low rate does.
  const context = new OfflineAudioContext(1, 1, 16_000)
  const { length, sampleRate, ...audio } = await context.decodeAudioData(await window.arrayBuffer())
  return length ? quietest(audio.getChannelData(0), sampleRate) : undefined
}
