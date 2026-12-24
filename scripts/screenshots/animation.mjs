// Makes the WebP files of a film out of its pictures: the poster of the video, and the animation for the README, where
// a video can't play.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const sharp = createRequire(join(import.meta.dirname, '../../site/package.json'))('sharp')
const quality = 55
// At this quality, the encoder leaves a pixel as it was if no color changes by more than this.
const unseen = 9

/** The chunks of a WebP file: its parts, each with a name of four letters. */
function chunks(file) {
  const found = []
  for (let at = 12; at < file.length;) {
    const size = file.readUInt32LE(at + 4)
    found.push({ name: file.toString('latin1', at, at + 4), data: file.subarray(at + 8, at + 8 + size) })
    at += 8 + size + (size % 2)
  }
  return found
}

function chunk(name, data) {
  const head = Buffer.alloc(8)
  head.write(name, 'latin1')
  head.writeUInt32LE(data.length, 4)
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)])
}

const bytes = (...numbers) =>
  Buffer.concat(
    numbers.map((number) => {
      const three = Buffer.alloc(3)
      three.writeUIntLE(number, 0, 3)
      return three
    }),
  )

/** The frames of one piece. If its pictures look the same to the encoder, the piece is one still picture. */
function frames(piece, { width, height }, duration) {
  const parts = chunks(piece)
  const moving = parts.filter(({ name }) => name === 'ANMF')
  if (moving.length) return moving.map(({ data }) => chunk('ANMF', data))
  const still = parts.filter(({ name }) => name.startsWith('VP8') && name !== 'VP8X')
  const place = bytes(0, 0, width - 1, height - 1, duration)
  return [
    chunk(
      'ANMF',
      Buffer.concat([place, Buffer.from([2]), ...still.map(({ name, data }) => chunk(name, data))]),
    ),
  ]
}

/**
 * Says where the animation needs a whole new picture. In a dark theme, much of what goes away differs so little from
 * the ground that the encoder would leave it there for good.
 */
async function pieces(pictures) {
  const starts = [0]
  let shown
  for (const [i, picture] of pictures.entries()) {
    const now = await sharp(picture).raw().toBuffer()
    let left = 0
    for (let p = 0; shown && p < now.length; p += 3) {
      const change = Math.max(
        Math.abs(now[p] - shown[p]),
        Math.abs(now[p + 1] - shown[p + 1]),
        Math.abs(now[p + 2] - shown[p + 2]),
      )
      if (change > unseen) now.copy(shown, p, p, p + 3)
      else if (change > 2) left++
    }
    // A piece of one picture would be no animation.
    const fits = i - starts.at(-1) > 1 && i < pictures.length - 1
    if (shown && left * 3 > now.length / 500 && fits) {
      starts.push(i)
      shown = now
    }
    shown ??= now
  }
  return starts
}

/** The picture that the website shows until the video plays. */
export const writePoster = (picture, file) =>
  sharp(picture).resize({ width: 1600 }).webp({ quality: 82 }).toFile(file)

/** Joins the pictures of a folder. The name of each is the number of its frame, at 30 a second. */
export async function writeAnimation(folder, file, width) {
  const names = readdirSync(folder).sort()
  const pictures = []
  const delays = []
  for (const [i, name] of names.entries()) {
    const picture = readFileSync(join(folder, name))
    const number = parseInt(name)
    const next = i + 1 < names.length ? parseInt(names[i + 1]) : number + 45
    const delay = Math.round(((next - number) * 1000) / 30)
    // PNG files of the same picture are the same.
    if (pictures.at(-1)?.equals(picture)) delays[delays.length - 1] += delay
    else {
      pictures.push(picture)
      delays.push(delay)
    }
  }
  const small = await Promise.all(
    pictures.map((picture) =>
      sharp(picture).resize({ width }).removeAlpha().png({ compressionLevel: 1 }).toBuffer(),
    ),
  )
  const starts = await pieces(small)
  const parts = await Promise.all(
    starts.map((start, i) =>
      sharp(small.slice(start, starts[i + 1]), { join: { animated: true }, limitInputPixels: false })
        .webp({ quality, effort: 4, delay: delays.slice(start, starts[i + 1]), loop: 0, mixed: true })
        .toBuffer(),
    ),
  )
  const { height } = await sharp(small[0]).metadata()
  const sum = (some) => some.reduce((a, b) => a + b, 0)
  const body = Buffer.concat([
    Buffer.from('WEBP', 'latin1'),
    // It moves and some frames have clear parts.
    chunk('VP8X', Buffer.concat([Buffer.from([0x12, 0, 0, 0]), bytes(width - 1, height - 1)])),
    // It has no ground of its own and never ends.
    chunk('ANIM', Buffer.alloc(6)),
    ...parts.flatMap((part, i) =>
      frames(part, { width, height }, sum(delays.slice(starts[i], starts[i + 1]))),
    ),
  ])
  writeFileSync(file, chunk('RIFF', body))
}
