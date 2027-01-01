import type { CellStyle, Color, Dxf, Model } from '@ironcalc/wasm'
import { sides, type Look, type Side } from './sheetFile'
import { areaOf, type Range } from './range'

// How cells look, between the words of the file and those of the engine.

const plain = { size: 12, font: 'Inter', format: 'general', align: 'general', valign: 'bottom' }
/** What the engine does to a cell with a link. */
export const linkLook: Look = { underline: true, color: '[10,0]' }

// Equal looks are equal texts, so these always have the same order.
const names = Object.fromEntries(
  [
    'format',
    'bold',
    'italic',
    'underline',
    'strike',
    'size',
    'font',
    'color',
    'fill',
    'align',
    'valign',
    'wrap',
    'border',
  ].map((name) => [name, undefined]),
)

const colorText = (color: Color) =>
  !color ? undefined : typeof color === 'string' ? color.toLowerCase() : JSON.stringify(color)
const engineColor = (text?: string) =>
  text?.startsWith('[') ? (JSON.parse(text) as [number, number]) : text || undefined

/** Without what is as in a new sheet. */
function tidy(look: Look) {
  const left = Object.entries({ ...names, ...look }).filter(
    ([name, value]) =>
      value !== undefined &&
      value !== false &&
      value !== '' &&
      value !== (plain as Partial<Record<string, unknown>>)[name],
  )
  return Object.fromEntries(left) as Look
}

function borderLook(border: CellStyle['border'] = {}) {
  const found = sides.flatMap((side): [Side, string][] => {
    const line = border[side]
    return line ? [[side, [line.style, colorText(line.color)].filter(Boolean).join(' ')]] : []
  })
  return found.length ? Object.fromEntries(found) : undefined
}

export const lookOf = ({ num_fmt, font, fill, alignment, border }: CellStyle) =>
  tidy({
    format: num_fmt,
    bold: font.b,
    italic: font.i,
    underline: font.u,
    strike: font.strike,
    size: font.sz,
    font: font.name,
    color: colorText(font.color),
    fill: colorText(fill.color),
    align: alignment?.horizontal,
    valign: alignment?.vertical,
    wrap: alignment?.wrap_text,
    border: borderLook(border),
  })

/** The look of a cell where a row with one crosses a column with another one. */
export const joined = (column: Look, row: Look) => tidy({ ...column, ...row })

/** The look of a cell that gets a link. */
export const withLink = (look: Look) => tidy({ ...look, ...linkLook })

const paths = {
  format: 'num_fmt',
  bold: 'font.b',
  italic: 'font.i',
  underline: 'font.u',
  strike: 'font.strike',
  size: 'font.size',
  font: 'font.name',
  color: 'font.color',
  fill: 'fill.color',
  align: 'alignment.horizontal',
  valign: 'alignment.vertical',
  wrap: 'alignment.wrap_text',
} as const

// A file can come from anywhere. What the engine doesn't know stays out, and the rest shows.
function attempt(change: () => void) {
  try {
    change()
  } catch {}
}

/** Gives plain cells a look. */
export function paint(model: Model, sheet: number, range: Range, look: Look) {
  const area = areaOf(sheet, range)
  for (const [name, path] of Object.entries(paths)) {
    const value = look[name as keyof typeof paths]
    if (value !== undefined) attempt(() => model.updateRangeStyle(area, path, String(value)))
  }
  const { border } = look
  if (!border || typeof border !== 'object') return
  const draw = (type: string, line?: string) => {
    const [style, color] = line?.split(' ') ?? []
    if (style)
      attempt(() => {
        const item = { style, color: engineColor(color) }
        model.setAreaWithBorder(area, { item, type } as Parameters<Model['setAreaWithBorder']>[1])
      })
  }
  // Each cell has these lines, so they are also between the cells.
  if (area.height > 1) draw('CenterH', border.top ?? border.bottom)
  if (area.width > 1) draw('CenterV', border.left ?? border.right)
  draw('Top', border.top)
  draw('Right', border.right)
  draw('Bottom', border.bottom)
  draw('Left', border.left)
}

/** The same for the look that a rule gives. */
export function ruleLook({ font, fill, border, num_fmt, alignment }: Dxf): Look {
  return tidy({
    format: num_fmt?.format_code,
    bold: font?.b,
    italic: font?.i,
    underline: font?.u,
    strike: font?.strike,
    size: font?.sz,
    font: font?.name,
    color: colorText(font?.color),
    fill: colorText(fill?.color),
    align: alignment?.horizontal,
    valign: alignment?.vertical,
    wrap: alignment?.wrap_text,
    border: borderLook(border),
  })
}

export function ruleStyle(look: Look = {}): Dxf {
  const { format, bold, italic, underline, strike, size, font, color, fill, align, valign, wrap, border } =
    look
  const given = <Part extends object>(part: Part) =>
    Object.values(part).some((value) => value !== undefined) ? part : undefined
  const style = {
    font: given({
      b: bold,
      i: italic,
      u: underline,
      strike,
      sz: size,
      name: font,
      color: engineColor(color),
    }),
    fill: fill ? { color: engineColor(fill) } : undefined,
    num_fmt: format ? { num_fmt_id: 0, format_code: format } : undefined,
    alignment: given({ horizontal: align, vertical: valign, wrap_text: wrap }),
    border:
      border &&
      Object.fromEntries(
        Object.entries(border).map(([side, line]) => {
          const [style, color] = line.split(' ')
          return [side, { style, color: engineColor(color) }]
        }),
      ),
  }
  // The engine takes only what is there.
  return JSON.parse(JSON.stringify(style))
}
