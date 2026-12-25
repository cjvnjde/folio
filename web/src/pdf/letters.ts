import type { collectSnapshotData } from 'dompdf.js'
import { blankFont } from './blankFont'

// The fonts of a PDF have Latin, Greek and Cyrillic letters. The device draws all others, such as
// Japanese or Arabic, with its own fonts, and the PDF gets a picture of them.

type Has = (char: number) => boolean

/** Tells which characters a TrueType font has. */
export function charsOf(font: Uint8Array): Has {
  const view = new DataView(font.buffer, font.byteOffset, font.byteLength)
  const chars = new Set<number>()
  const tag = (at: number) => String.fromCharCode(...font.subarray(at, at + 4))
  let cmap = 0
  for (let i = 0; i < view.getUint16(4); i++)
    if (tag(12 + i * 16) === 'cmap') cmap = view.getUint32(12 + i * 16 + 8)
  if (!cmap) return () => false
  for (let i = 0; i < view.getUint16(cmap + 2); i++) {
    const at = cmap + view.getUint32(cmap + 4 + i * 8 + 4)
    const format = view.getUint16(at)
    if (format === 12)
      for (let group = 0; group < view.getUint32(at + 12); group++) {
        const from = at + 16 + group * 12
        for (let char = view.getUint32(from); char <= view.getUint32(from + 4); char++) chars.add(char)
      }
    if (format !== 4) continue
    // Ends, starts, deltas and offsets, each a list with one number for every segment.
    const size = view.getUint16(at + 6)
    const [ends, starts, deltas, offsets] = [14, 16 + size, 16 + size * 2, 16 + size * 3].map((by) => at + by)
    for (let segment = 0; segment < size; segment += 2) {
      const delta = view.getUint16(deltas + segment)
      const offset = view.getUint16(offsets + segment)
      const start = view.getUint16(starts + segment)
      for (let char = start; char <= view.getUint16(ends + segment) && char < 0xffff; char++) {
        const glyph = offset
          ? view.getUint16(offsets + segment + offset + (char - start) * 2)
          : (char + delta) & 0xffff
        if (glyph) chars.add(char)
      }
    }
  }
  return (char) => chars.has(char)
}

// These have no shape of their own.
const invisible = /[\p{Z}\p{C}\u{fe00}-\u{fe0f}]/u
const mark = /\p{M}/u
const joins = /[^\p{L}\p{M}]/u

/**
 * The stretches of a text that a font can't write. What stands between two such letters, such as
 * a space or a number, belongs to them, because it is part of their line and its direction.
 */
export function missingIn(text: string, has: Has) {
  const found: [from: number, to: number][] = []
  // Whether only spaces, signs and numbers came since the last one.
  let near = false
  let before = 0
  let at = 0
  for (const char of text) {
    const end = at + char.length
    if (!invisible.test(char) && !has(char.codePointAt(0)!)) {
      const last = found.at(-1)
      // An accent is drawn together with its letter.
      const start = mark.test(char) ? before : at
      if (last && (near || start <= last[1])) last[1] = end
      else found.push([start, end])
      near = true
    } else if (!joins.test(char)) near = false
    if (!mark.test(char)) before = at
    at = end
  }
  return found
}

type Snapshot = Awaited<ReturnType<typeof collectSnapshotData>>
type Piece = Snapshot['nodes'][number]
type Color = NonNullable<Piece['bg']>
type Font = NonNullable<Piece['font']>
type Line = NonNullable<Piece['lines']>[number]

// How dompdf.js marks a picture, and what it may not cut at the end of a page.
const F_IMAGE = 0x40
const F_DIVISION_DISABLE = 0x100
const F_AVOID_IMAGE_SPLIT = 0x1000

const css = ([red, green, blue]: Color) => `rgb(${[red, green, blue].map((part) => part * 255).join(' ')})`

/** How many dots the picture of a letter has for each pixel of the page. */
const dots = 2.5

const canvas = () => document.createElement('canvas').getContext('2d')!

const fontAt = (font: Font, size: number) =>
  `${font.italic ? 'italic' : ''} ${font.weight} ${size}px "${font.family}", system-ui, sans-serif`

// One line of text as a picture, in the place that the page gives it.
async function draw(text: string, font: Font, width: number, height: number, behind: string) {
  const context = canvas()
  context.canvas.width = Math.ceil(width * dots)
  context.canvas.height = Math.ceil(height * dots)
  context.scale(dots, dots)
  context.fillStyle = behind
  context.fillRect(0, 0, width + 1, height + 1)
  context.fillStyle = css(font.color)
  context.font = fontAt(font, font.sizePx)
  context.textAlign = 'left'
  // The place of the line follows from the font of the text around it.
  const { fontBoundingBoxAscent: above, fontBoundingBoxDescent: below } = context.measureText('x')
  const base = (height - above - below) / 2 + above
  context.fillText(text, 0, base)
  if (font.decorationLineMask & 1) context.fillRect(0, base + font.sizePx * 0.12, width, font.sizePx / 15)
  if (font.decorationLineMask & 2) context.fillRect(0, base - font.sizePx * 0.28, width, font.sizePx / 15)
  const blob = await new Promise<Blob | null>((done) => context.canvas.toBlob(done, 'image/jpeg', 0.92))
  if (!blob) throw new Error('Could not draw the letters for the PDF')
  const { width: across, height: down } = context.canvas
  return { width: across, height: down, format: 0, bytes: new Uint8Array(await blob.arrayBuffer()) }
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const turned = String.raw`[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]`
const rightToLeft = new RegExp(String.raw`${turned}(?:[^\p{L}]*${turned})*`, 'gu')

const reverse = (text: string) =>
  [...graphemes.segment(text)]
    .map(({ segment }) => segment)
    .reverse()
    .join('')

/** The letters of a line from left to right, which is how a PDF has them. Numbers never turn around. */
export const fromLeft = (text: string) =>
  text.replace(rightToLeft, (words) => reverse(words).replace(/\p{Nd}+/gu, reverse))

const blank = 'Folio Blank'

/**
 * Puts pictures in place of the text that the fonts can't write. The text itself stays there
 * unseen, so that it can be selected, copied and found. Everything else stays where it is:
 * nothing is in the way of the end of a page any more (see pages.ts), and the library must not
 * move it again.
 */
export async function finish(data: Snapshot, fontOf: (family: string) => Has | undefined) {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const nodes: Piece[] = []
  // Pieces name others by their number, which changes here.
  const now = new Map<number, number>()
  const widths = new Map<number, number>()
  const measure = canvas()
  const behind = (piece?: Piece): string =>
    !piece ? '#fff' : piece.bg ? css(piece.bg) : behind(nodes[piece.parent])

  // The text of one line, unseen.
  function hide(piece: Piece, font: Font, line: Line, words: string) {
    measure.font = fontAt(font, 100)
    for (const char of words) {
      const code = char.codePointAt(0)!
      if (!widths.has(code)) widths.set(code, measure.measureText(char).width / 100)
    }
    const text = fromLeft(words)
    nodes.push({
      ...piece,
      id: nodes.length,
      parent: now.get(piece.parent) ?? -1,
      text,
      font: { ...font, family: blank, weight: 400, italic: 0, preserveWhitespace: 1, decorationLineMask: 0 },
      lines: [{ ...line, start: 0, end: encoder.encode(text).length }],
      renderMode: 3,
    })
  }

  for (const piece of data.nodes) {
    const parent = now.get(piece.parent) ?? -1
    const { text, font, lines, renderMode } = piece
    const has = font && fontOf(font.family)
    if (text && lines && has && missingIn(text, has).length) {
      now.set(piece.id, nodes.length)
      const bytes = encoder.encode(text)
      for (const line of lines) {
        const words = decoder.decode(bytes.subarray(line.start, line.end)).trim()
        if (!words) continue
        hide(piece, font, line, words)
        // The library has drawn some already, such as emoji.
        if (renderMode) continue
        // As high as the line, so that it covers nothing of those around it.
        const height = Math.max(line.h, font.lineHeightPx)
        const image = await draw(words, font, line.w + 1, height, behind(nodes[parent]))
        const id = data.images.length + 1
        data.images.push({ id, ...image })
        nodes.push({
          id: nodes.length,
          parent,
          kind: 2,
          x: line.x,
          y: line.y - (height - line.h) / 2,
          w: image.width / dots,
          h: image.height / dots,
          flags: F_IMAGE,
          overflowHidden: false,
          renderMode: 0,
          divisionDisable: false,
          pageBreak: false,
          imageId: id,
          objectFit: 0,
        })
      }
      continue
    }
    now.set(piece.id, nodes.length)
    const block = piece.ext?.containingBlock
    nodes.push({
      ...piece,
      flags: piece.flags & ~(F_DIVISION_DISABLE | F_AVOID_IMAGE_SPLIT),
      divisionDisable: false,
      // A line break in the source is a space, and takes as many bytes.
      text: text?.replaceAll('\n', ' '),
      font: font && { ...font, preserveWhitespace: 1 },
      id: nodes.length,
      parent,
      ext: piece.ext && {
        ...piece.ext,
        breakBefore: 0,
        breakAfter: 0,
        tableRole: 0,
        tableFlags: 0,
        containingBlock: block === undefined ? block : (now.get(block) ?? -1),
      },
    })
  }
  data.nodes = nodes
  if (widths.size)
    data.fonts.push({ family: blank, style: 0, weight: 400, iconFont: false, bytes: blankFont(widths) })
}
