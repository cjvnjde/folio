import type { CellStyle, ExtendedCellStyle, Icon, Model } from '@ironcalc/wasm'
import { isImported } from './imports'
import { isIn, type Range } from './range'
import { cellsIn } from './scan'
import { kinds } from './values'
import './drawnSheet.css'

// A sheet as a table that is only to look at, in a note, in the chat, in a PDF or in the history.

export interface TabOptions {
  /** At most so many rows and columns. */
  rows: number
  columns: number
  /** At least so many rows and columns, e.g. blank cells to scroll or arrow into while editing. */
  minRows?: number
  minColumns?: number
  /** Makes everything smaller where the tab is wider than this. */
  fit?: number
  /** Draws the text of a cell with a link. */
  link: (target: string, text: string) => HTMLElement | string
}

export interface DrawnTab {
  name: string
  table: HTMLTableElement
  /** How many rows have something in them. */
  rows: number
  /** How many columns are drawn. */
  columns: number
}

const symbols: Record<Icon, string> = {
  ArrowUp: '↑',
  ArrowRight: '→',
  ArrowDown: '↓',
  ArrowAngleUp: '↗',
  ArrowAngleDown: '↘',
  Circle: '●',
  TriangleUp: '△',
  TriangleDown: '▽',
  FlatRectangle: '▬',
  Rhombus: '◆',
  Flag: '⚑',
  Check: '✓',
  Cross: '✕',
  Exclamation: '!',
  Star: '★',
  Heart: '♥',
  ThumbsUp: '▲',
  ThumbsDown: '▼',
  TriangleUpFilled: '▲',
  TriangleDownFilled: '▼',
}

/** Draws the tabs that anyone can see, one table for each. */
export function drawTabs(model: Model, options: TabOptions): DrawnTab[] {
  return model
    .getWorksheetsProperties()
    .flatMap(({ name, state }, sheet) =>
      state !== 'visible' || isImported(name) ? [] : [{ name, ...drawTab(model, sheet, options) }],
    )
}

/** The cells from the first one to the last one that has something to see. */
function shownRange(model: Model, sheet: number, merged: Range[]): Range {
  let bottom = 0
  let right = 0
  for (const { row, column, text, style } of cellsIn(model, sheet)) {
    const { border } = style
    if (!text && !style.fill.color && !Object.values(border ?? {}).some(Boolean)) continue
    bottom = Math.max(bottom, row)
    right = Math.max(right, column)
  }
  for (const area of merged)
    if (area.top <= bottom && area.left <= right) {
      bottom = Math.max(bottom, area.bottom)
      right = Math.max(right, area.right)
    }
  // An empty one looks like a sheet too.
  return { top: 1, left: 1, bottom: bottom || 5, right: right || 5 }
}

export function drawTab(
  model: Model,
  sheet: number,
  { rows, columns, minRows = 0, minColumns = 0, fit = Infinity, link }: TabOptions,
) {
  const merged = model.getMergedCells(sheet).map(({ row, column, width, height }) => ({
    top: row,
    left: column,
    bottom: row + height - 1,
    right: column + width - 1,
  }))
  const all = shownRange(model, sheet, merged)
  const bottom = Math.max(all.bottom, Math.min(minRows, rows))
  const right = Math.min(Math.max(all.right, minColumns), columns)
  const table = document.createElement('table')
  table.className = 'drawn-sheet'
  table.classList.toggle('has-grid', model.getShowGridLines(sheet))

  const widths = Array.from({ length: right }, (_, i) => Math.round(model.getColumnWidth(sheet, i + 1)))
  const sizes = document.createElement('colgroup')
  const whole = widths.reduce((sum, width) => sum + width, 0)
  const scale = Math.min(1, fit / whole)
  const pixels = (size: number) => `${size * scale}px`
  for (const width of widths.filter(Boolean)) {
    const size = document.createElement('col')
    size.style.width = pixels(width)
    sizes.append(size)
  }
  table.style.width = pixels(whole)
  if (scale < 1) table.style.fontSize = pixels(12)
  const body = document.createElement('tbody')
  table.append(sizes, body)

  const links = new Map(model.getLinks(sheet).map((link) => [`${link.row}:${link.column}`, link]))
  const isShown = (column: number) => widths[column - 1] > 0
  let drawn = 0
  for (let row = 1; row <= bottom && drawn < rows; row++) {
    const height = Math.round(model.getRowHeight(sheet, row))
    if (!height) continue
    drawn++
    const line = body.insertRow()
    line.style.height = pixels(height)
    const { styles, style_indices, texts } = model.getCellsBlock(sheet, row, 1, widths.length, 1)
    const words = new Map(texts.map((text) => [text.column, text]))
    const styleOf = (column: number) => styles[style_indices[column - 1]]
    for (let column = 1; column <= widths.length; column++) {
      if (!isShown(column)) continue
      const area = merged.find((area) => isIn(area, row, column))
      // The first cell of the area that is not hidden has all of it.
      if (area && !isFirst(area, row, column)) continue
      const text = area ? model.getCellsBlock(sheet, area.top, area.left, 1, 1).texts[0] : words.get(column)
      const style = area ? model.getCellsBlock(sheet, area.top, area.left, 1, 1).styles[0] : styleOf(column)
      const cell = line.insertCell()
      cell.dataset.cell = `${area?.top ?? row}:${area?.left ?? column}`
      paint(model, cell, style, text?.cell_type)
      if (style.style.font.sz !== 12) cell.style.fontSize = pixels(style.style.font.sz)
      if (area) {
        const across = widths.slice(area.left - 1, area.right).filter(Boolean).length
        cell.colSpan = across
        cell.rowSpan = Math.max(
          1,
          Array.from({ length: area.bottom - area.top + 1 }, (_, i) => area.top + i).filter((row) =>
            model.getRowHeight(sheet, row),
          ).length,
        )
      }
      if (!text) continue
      if (text.color) cell.style.color = text.color
      const target = links.get(`${area?.top ?? row}:${area?.left ?? column}`)
      const content = target
        ? link(target.type === 'External' ? target.target : `#${target.location}`, text.text)
        : text.text
      if (style.data_bar?.show_value === false || style.icon?.show_value === false) continue
      cell.append(content)
      // A long text goes on over the empty cells beside it.
      const { alignment } = style.style
      const stays =
        area || alignment?.wrap_text || text.cell_type !== kinds.text || !isLeft(alignment?.horizontal)
      if (stays) continue
      const needed = lengthOf(text.text, style.style)
      let room = widths[column - 1]
      let next = column + 1
      const isFree = (column: number) =>
        !words.has(column) &&
        !merged.some((area) => isIn(area, row, column)) &&
        !styleOf(column).style.fill.color &&
        !Object.values(styleOf(column).style.border ?? {}).some(Boolean)
      for (; next <= widths.length && room < needed && isFree(next); next++) {
        room += widths[next - 1]
        if (isShown(next)) cell.colSpan++
      }
      column = next - 1
    }
  }

  function isFirst({ top, left }: Range, row: number, column: number) {
    for (let before = top; before < row; before++) if (model.getRowHeight(sheet, before)) return false
    for (let before = left; before < column; before++) if (isShown(before)) return false
    return true
  }
  return { table, rows: all.bottom, columns: widths.length }
}

const isLeft = (align?: string) => !align || align === 'general' || align === 'left'

/** The sides in the words of CSS for what the engine calls a line. */
const lines: Record<string, string> = {
  thin: '1px solid',
  medium: '2px solid',
  thick: '3px solid',
  double: '3px double',
  dotted: '1px dotted',
  slantdashdot: '1px dashed',
  mediumdashed: '2px dashed',
  mediumdashdotdot: '2px dashed',
  mediumdashdot: '2px dashed',
}

function paint(
  model: Model,
  cell: HTMLElement,
  { style, data_bar, icon, rating }: ExtendedCellStyle,
  kind = 0,
) {
  const { font, fill, border, alignment } = style
  const css = cell.style
  if (font.b) css.fontWeight = '600'
  if (font.i) css.fontStyle = 'italic'
  const line = [font.u && 'underline', font.strike && 'line-through'].filter(Boolean).join(' ')
  if (line) css.textDecorationLine = line
  if (font.name && font.name !== 'Inter')
    css.fontFamily = `"${font.name.replace(/["\\]/g, '')}", system-ui, sans-serif`
  if (font.color) css.color = model.resolveColor(font.color)
  if (fill.color) {
    css.backgroundColor = css.borderColor = model.resolveColor(fill.color)
    cell.classList.add('is-filled')
  }
  for (const side of ['top', 'right', 'bottom', 'left'] as const) {
    const edge = border?.[side]
    if (edge)
      css.setProperty(
        `border-${side}`,
        `${lines[edge.style] ?? lines.thin} ${model.resolveColor(edge.color) || 'currentColor'}`,
      )
  }
  const align = alignment?.horizontal
  if (align && align !== 'general') css.textAlign = align === 'centerContinuous' ? 'center' : align
  else if (kind === kinds.number) css.textAlign = 'end'
  else if (kind === kinds.boolean || kind === kinds.error) css.textAlign = 'center'
  const valign = alignment?.vertical
  if (valign && valign !== 'bottom') css.verticalAlign = valign === 'center' ? 'middle' : valign
  if (alignment?.wrap_text) css.whiteSpace = 'pre-wrap'

  if (data_bar) {
    const { value, axis_position: axis, positive_color, negative_color } = data_bar
    const color = model.resolveColor(value >= axis ? positive_color : negative_color)
    const [from, to] = [Math.min(value, axis), Math.max(value, axis)].map((part) => `${part * 100}%`)
    css.backgroundImage = `linear-gradient(to right, transparent ${from}, ${color} ${from} ${to}, transparent ${to})`
  }
  if (icon) cell.append(symbol(symbols[icon.icon], model.resolveColor(icon.color)))
  if (rating) cell.append(symbol(symbols[rating.icon].repeat(rating.count), model.resolveColor(rating.color)))
}

function symbol(text: string, color: string) {
  const mark = document.createElement('span')
  mark.className = 'drawn-sheet-icon'
  mark.style.color = color
  mark.textContent = text
  return mark
}

let pen: CanvasRenderingContext2D | null | undefined
/** How wide a text is, with the space beside it. */
function lengthOf(text: string, { font }: CellStyle) {
  pen ??= document.createElement('canvas').getContext('2d')
  if (!pen) return 0
  pen.font = `${font.i ? 'italic ' : ''}${font.b ? 600 : 400} ${font.sz}px system-ui, sans-serif`
  return pen.measureText(text).width + 12
}
