// A font whose letters are all empty. Text that a PDF only has as a picture lies unseen over that
// in this font, so that people can select, copy and find it.

const unitsPerEm = 1000

function table(length: number, write: (view: DataView) => void) {
  const bytes = new Uint8Array(length)
  write(new DataView(bytes.buffer))
  return bytes
}

/** Makes the font for some letters, by their number, with the part of the font size that each is wide. */
export function blankFont(widths: Map<number, number>) {
  const chars = [...widths].sort(([one], [other]) => one - other)
  // The first letter of a font stands for all that it doesn't have.
  const count = chars.length + 1
  const tables: Record<string, Uint8Array> = {
    cmap: table(28 + 12 * chars.length, (view) => {
      view.setUint16(2, 1)
      // Windows, all of Unicode.
      view.setUint16(4, 3)
      view.setUint16(6, 10)
      view.setUint32(8, 12)
      view.setUint16(12, 12)
      view.setUint32(16, 16 + 12 * chars.length)
      view.setUint32(24, chars.length)
      for (const [i, [char]] of chars.entries())
        [char, char, i + 1].forEach((value, part) => view.setUint32(28 + 12 * i + 4 * part, value))
    }),
    glyf: new Uint8Array(4),
    head: table(54, (view) => {
      view.setUint32(0, 0x10000)
      view.setUint32(12, 0x5f0f3cf5)
      view.setUint16(18, unitsPerEm)
      view.setInt16(38, -200)
      view.setInt16(40, unitsPerEm)
      view.setInt16(42, 800)
      view.setInt16(48, 2)
    }),
    hhea: table(36, (view) => {
      view.setUint32(0, 0x10000)
      view.setInt16(4, 800)
      view.setInt16(6, -200)
      view.setUint16(10, unitsPerEm)
      view.setInt16(18, 1)
      view.setUint16(34, count)
    }),
    hmtx: table(4 * count, (view) => {
      for (const [i, [, width]] of chars.entries())
        view.setUint16(4 * (i + 1), Math.min(65535, Math.round(width * unitsPerEm)))
    }),
    // Where the shape of each letter begins and ends: all at the same place.
    loca: new Uint8Array(2 * (count + 1)),
    maxp: table(32, (view) => {
      view.setUint32(0, 0x10000)
      view.setUint16(4, count)
    }),
    post: table(32, (view) => view.setUint32(0, 0x30000)),
  }
  const names = Object.keys(tables)
  const start = 12 + 16 * names.length
  const size = names.reduce((sum, name) => sum + Math.ceil(tables[name].length / 4) * 4, start)
  const font = new Uint8Array(size)
  const view = new DataView(font.buffer)
  const power = Math.floor(Math.log2(names.length))
  view.setUint32(0, 0x10000)
  view.setUint16(4, names.length)
  view.setUint16(6, 16 << power)
  view.setUint16(8, power)
  view.setUint16(10, 16 * names.length - (16 << power))
  let at = start
  for (const [i, name] of names.entries()) {
    const entry = 12 + 16 * i
    font.set(new TextEncoder().encode(name), entry)
    font.set(tables[name], at)
    const padded = Math.ceil(tables[name].length / 4) * 4
    let sum = 0
    for (let part = at; part < at + padded; part += 4) sum = (sum + view.getUint32(part)) >>> 0
    view.setUint32(entry + 4, sum)
    view.setUint32(entry + 8, at)
    view.setUint32(entry + 12, tables[name].length)
    at += padded
  }
  return font
}
