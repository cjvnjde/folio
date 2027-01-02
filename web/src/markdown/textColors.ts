/**
 * Curated light/dark-adaptive palettes for inline text color and highlight color.
 *
 * Text color writes portable HTML:       <span style="color:#c43343">text</span>
 * Yellow highlight uses native Markdown: ==text==
 * Other highlights write portable HTML:  <mark style="background:#dcebff">text</mark>
 *
 * Folio recognizes its palette hexes and renders them with theme-adaptive CSS variables
 * (--ink-* and --hl-*) so light, dark, and paper PDF all stay legible, while still
 * rendering any other valid hex/named color safely.
 */

export interface Swatch<Id extends string> {
  id: Id
  label: string
  /** Stored hex value (empty for default/none, '==' for native yellow highlight). */
  hex: string
}

export const TEXT_COLORS = [
  { id: 'default', label: 'Default', hex: '' },
  { id: 'gray', label: 'Gray', hex: '#696967' },
  { id: 'red', label: 'Red', hex: '#c43343' },
  { id: 'orange', label: 'Orange', hex: '#c05a17' },
  { id: 'yellow', label: 'Amber', hex: '#946300' },
  { id: 'green', label: 'Green', hex: '#2f7a4d' },
  { id: 'blue', label: 'Blue', hex: '#2268bd' },
  { id: 'purple', label: 'Purple', hex: '#8452a1' },
] as const satisfies readonly Swatch<string>[]

export type TextColorId = (typeof TEXT_COLORS)[number]['id']
export type ActiveTextColor = Exclude<TextColorId, 'default'>

export const HIGHLIGHT_COLORS = [
  { id: 'none', label: 'None', hex: '' },
  { id: 'gray', label: 'Gray', hex: '#ebebea' },
  { id: 'red', label: 'Red', hex: '#fde2e4' },
  { id: 'orange', label: 'Orange', hex: '#fde8d3' },
  { id: 'yellow', label: 'Yellow', hex: '==' },
  { id: 'green', label: 'Green', hex: '#d9f2e2' },
  { id: 'blue', label: 'Blue', hex: '#dcebff' },
  { id: 'purple', label: 'Purple', hex: '#ede0f7' },
] as const satisfies readonly Swatch<string>[]

export type HighlightColorId = (typeof HIGHLIGHT_COLORS)[number]['id']
export type ActiveHighlightColor = Exclude<HighlightColorId, 'none'>

const inkByHex = new Map<string, ActiveTextColor>(
  TEXT_COLORS.filter((swatch): swatch is (typeof TEXT_COLORS)[number] & { id: ActiveTextColor } =>
    Boolean(swatch.hex),
  ).map((swatch) => [swatch.hex, swatch.id]),
)

const hlByHex = new Map<string, ActiveHighlightColor>(
  HIGHLIGHT_COLORS.filter(
    (swatch): swatch is (typeof HIGHLIGHT_COLORS)[number] & { id: ActiveHighlightColor } =>
      swatch.hex.startsWith('#'),
  ).map((swatch) => [swatch.hex, swatch.id]),
)

const namedColors = new Set([
  'black',
  'blue',
  'brown',
  'coral',
  'crimson',
  'cyan',
  'darkblue',
  'darkgreen',
  'darkred',
  'gold',
  'gray',
  'green',
  'grey',
  'indigo',
  'magenta',
  'maroon',
  'navy',
  'olive',
  'orange',
  'pink',
  'purple',
  'red',
  'silver',
  'teal',
  'violet',
  'white',
  'yellow',
])

/** Validates and normalizes a safe inline CSS color value (#rrggbb or a known named color). */
export function parseSafeColor(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase()
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/.exec(trimmed)?.[1]
  if (hex) return '#' + (hex.length === 3 ? hex.replace(/./g, '$&$&') : hex)
  return namedColors.has(trimmed) ? trimmed : null
}

/** Converts an rgb(...) or rgba(...) color (e.g. from pasted DOM styles) to #rrggbb. */
export function rgbToHex(raw: string): string | null {
  const match = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
    raw.trim(),
  )
  if (!match) return null
  const alpha = match[4] === undefined ? 1 : Number(match[4])
  if (alpha <= 0) return null
  const channels = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (channels.some((n) => n > 255)) return null
  return '#' + channels.map((n) => n.toString(16).padStart(2, '0')).join('')
}

/** Maps a normalized color back to a Folio text color palette ID, if it belongs to the palette. */
export function textColorId(color: string): ActiveTextColor | null {
  const safe = parseSafeColor(color)
  return safe ? (inkByHex.get(safe) ?? null) : null
}

/** Maps a normalized color back to a Folio highlight palette ID, if it belongs to the palette. */
export function highlightColorId(color: string): ActiveHighlightColor | null {
  const safe = parseSafeColor(color)
  return safe ? (hlByHex.get(safe) ?? null) : null
}

/** Reads a single safe `color` or `background`/`background-color` value from a style attribute. */
export function safeStyleColor(
  style: string | null | undefined,
  kind: 'color' | 'background',
): string | null {
  if (!style) return null
  const declarations = style
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
  if (!declarations.length) return null
  const pattern = kind === 'color' ? /^color\s*:\s*(.+)$/i : /^background(?:-color)?\s*:\s*(.+)$/i
  let found: string | null = null
  for (const decl of declarations) {
    const match = pattern.exec(decl)
    if (!match) return null
    const color = parseSafeColor(match[1]) ?? rgbToHex(match[1])
    if (!color) return null
    found = color
  }
  return found
}

const colorSpanPattern = /^<span\s+style=(?:"([^"<>]*)"|'([^'<>]*)')\s*>/i
const highlightMarkPattern = /^<mark\s+style=(?:"([^"<>]*)"|'([^'<>]*)')\s*>/i

/** Matches `<span style="color:...">` at the start of text. Returns end length and safe color. */
export function matchColorSpanOpen(text: string): { length: number; color: string } | null {
  const match = colorSpanPattern.exec(text)
  if (!match) return null
  const color = safeStyleColor(match[1] ?? match[2], 'color')
  return color ? { length: match[0].length, color } : null
}

/** Matches `<mark style="background:...">` at the start of text. Returns end length and safe color. */
export function matchHighlightMarkOpen(text: string): { length: number; color: string } | null {
  const match = highlightMarkPattern.exec(text)
  if (!match) return null
  const color = safeStyleColor(match[1] ?? match[2], 'background')
  return color ? { length: match[0].length, color } : null
}

/** Opening and closing delimiters for a Folio text color ID. */
export function textColorDelimiters(id: ActiveTextColor): [string, string] {
  const hex = TEXT_COLORS.find((swatch) => swatch.id === id)!.hex
  return [`<span style="color:${hex}">`, '</span>']
}

/** Opening and closing delimiters for a Folio highlight color ID. */
export function highlightColorDelimiters(id: ActiveHighlightColor): [string, string] {
  const hex = HIGHLIGHT_COLORS.find((swatch) => swatch.id === id)!.hex
  return hex === '==' ? ['==', '=='] : [`<mark style="background:${hex}">`, '</mark>']
}
