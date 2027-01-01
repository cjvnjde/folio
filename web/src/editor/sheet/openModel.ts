import { Model } from '@ironcalc/wasm'
import { linkLook, paint, ruleStyle } from './look'
import { areaOf, isIn, lastColumn, lastRow, rangeAt, type Range } from './range'
import type { Look, SheetFile, Size, Tab } from './sheetFile'
import { momentOf, typed } from './values'

// Makes a workbook of a file. What the engine doesn't take stays out, and the rest is there.

function attempt(change: () => void) {
  try {
    change()
    return true
  } catch {
    return false
  }
}

const isColumns = ({ top, bottom }: Range) => top === 1 && bottom === lastRow
const isRows = ({ left, right }: Range) => left === 1 && right === lastColumn

/** The looks of a tab, and what each cell has after all of them. */
export class Looks {
  readonly columns: [Range, Look][] = []
  readonly rows: [Range, Look][] = []
  readonly cells: [Range, Look][] = []
  // Only rows with a look of their own, so that a long list stays fast.
  private readonly byRow = new Map<number, [Range, Look][]>()

  constructor(looks: Tab['looks'] = {}) {
    for (const [name, look] of Object.entries(looks)) {
      const range = rangeAt(name)
      if (!range || typeof look !== 'object' || look === null) continue
      const list = isColumns(range) ? this.columns : isRows(range) ? this.rows : this.cells
      list.push([range, look])
      if (list === this.cells && range.bottom - range.top < 100_000)
        for (let row = range.top; row <= range.bottom; row++) {
          const others = this.byRow.get(row)
          if (others) others.push([range, look])
          else this.byRow.set(row, [[range, look]])
        }
    }
  }

  /** What a cell has as a part of its row or column. */
  below(row: number, column: number): Look {
    const on = [...this.columns, ...this.rows].filter(([range]) => isIn(range, row, column))
    return Object.assign({}, ...on.map(([, look]) => look)) as Look
  }
  /** What a cell has for itself. */
  own(row: number, column: number) {
    const on = this.byRow.get(row)?.filter(([range]) => isIn(range, row, column)) ?? []
    return on.length > 1 ? (Object.assign({}, ...on.map(([, look]) => look)) as Look) : on[0]?.[1]
  }
  at(row: number, column: number) {
    return this.own(row, column) ?? this.below(row, column)
  }
  /** Whether cells in a range are on a row or column with a look. */
  isOnLine({ top, left, bottom, right }: Range) {
    return [...this.rows, ...this.columns].some(
      ([range]) => range.top <= bottom && range.bottom >= top && range.left <= right && range.right >= left,
    )
  }
}

function resize(model: Model, sheet: number, sizes: Record<string, Size> = {}, axis: 'rows' | 'columns') {
  const [set, hide] =
    axis === 'rows'
      ? [model.setRowsHeight.bind(model), model.setRowsHidden.bind(model)]
      : [model.setColumnsWidth.bind(model), model.setColumnsHidden.bind(model)]
  for (const [name, size] of Object.entries(sizes)) {
    const range = rangeAt(name.includes(':') ? name : `${name}:${name}`)
    if (!range) continue
    const [first, last] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right]
    const { size: pixels, hidden } = typeof size === 'object' && size ? size : { size, hidden: false }
    if (typeof pixels === 'number' && pixels >= 0) attempt(() => set(sheet, first, last, pixels))
    if (hidden) attempt(() => hide(sheet, first, last, true))
  }
}

function fillTab(model: Model, sheet: number, tab: Tab) {
  const merged = (tab.merged ?? []).flatMap((name) => {
    const range = typeof name === 'string' ? rangeAt(name) : undefined
    return range && attempt(() => model.mergeCells(areaOf(sheet, range))) ? [range] : []
  })
  const looks = new Looks(tab.looks)
  for (const [range, look] of [...looks.columns, ...looks.rows]) paint(model, sheet, range, look)
  const clear = ({ top, left, bottom, right }: Range) =>
    attempt(() => model.rangeClearFormatting(sheet, top, left, bottom, right))
  for (const [range, look] of looks.cells) {
    if (looks.isOnLine(range)) clear(range)
    paint(model, sheet, range, look)
  }

  const restore = (row: number, column: number, format: string) =>
    attempt(() => model.updateRangeStyle({ sheet, row, column, width: 1, height: 1 }, 'num_fmt', format))
  const type = (row: number, column: number, content: string) =>
    attempt(() => model.setUserInput(sheet, row, column, content))
  for (const [name, value] of Object.entries(tab.cells ?? {})) {
    const range = rangeAt(name)
    if (!range || range.top !== range.bottom || range.left !== range.right) continue
    if (!['string', 'number', 'boolean'].includes(typeof value)) continue
    const { top: row, left: column } = range
    if (merged.some((area) => isIn(area, row, column) && (area.top !== row || area.left !== column))) continue
    const moment = typeof value === 'string' ? momentOf(value) : undefined
    const content = typed(moment ? moment.number : value)
    // A file that someone else wrote can have a formula that no one could type. It is a text then.
    if (!type(row, column, content)) type(row, column, `'${content}`)
    const { format } = looks.at(row, column)
    // What is typed can bring a format along, such as that of the cells in a formula. The file
    // knows better. Only a date that says nothing else, or 5%, keeps the one that it brought.
    if (format || moment) restore(row, column, format ?? moment!.format)
    else if (typeof value === 'number' ? /e/.test(content) : content.startsWith('='))
      restore(row, column, 'general')
  }
  for (const [name, formula] of Object.entries(tab.arrays ?? {})) {
    const range = rangeAt(name)
    if (!range || typeof formula !== 'string') continue
    const { row, column, width, height } = areaOf(sheet, range)
    attempt(() => model.setUserArrayFormula(sheet, row, column, width, height, formula))
    restore(row, column, looks.at(row, column).format ?? 'general')
  }

  for (const [name, target] of Object.entries(tab.links ?? {})) {
    const range = rangeAt(name)
    if (!range || typeof target !== 'string' || !target) continue
    const { top: row, left: column } = range
    const link = target.startsWith('#')
      ? ({ type: 'Internal', location: target.slice(1) } as const)
      : ({ type: 'External', target } as const)
    attempt(() => model.setCellLink(sheet, row, column, link, null))
    const own = looks.own(row, column)
    if (!own || (own.underline === linkLook.underline && own.color === linkLook.color)) continue
    const at = { top: row, left: column, bottom: row, right: column }
    const { num_fmt } = model.getCellStyle(sheet, row, column).style
    clear(at)
    paint(model, sheet, at, { format: num_fmt, ...own })
  }

  // The engine puts a new rule before the others.
  for (const rule of (tab.rules ?? []).toReversed()) {
    const { range, look, ...rest } = rule
    const whole = String(range).replace(/\$?([a-z]+):\$?([a-z]+)(?![a-z\d])/gi, `$11:$2${lastRow}`)
    const isPlain = ['ColorScale', 'DataBar', 'IconSet', 'IconRating'].includes(rule.type)
    attempt(() =>
      model.addConditionalFormatting(sheet, whole, {
        ...(isPlain ? {} : { stop_if_true: false, format: ruleStyle(look) }),
        ...(rule.type === 'CellIs' ? { formula2: null } : {}),
        ...rest,
      } as Parameters<Model['addConditionalFormatting']>[2]),
    )
  }
  resize(model, sheet, tab.columns, 'columns')
  resize(model, sheet, tab.rows, 'rows')
  const { filter } = tab
  if (filter && typeof filter === 'object')
    attempt(() => model.setAutoFilter(sheet, { columns: [], ...filter }))
  if (tab.frozenRows) attempt(() => model.setFrozenRowsCount(sheet, tab.frozenRows!))
  if (tab.frozenColumns) attempt(() => model.setFrozenColumnsCount(sheet, tab.frozenColumns!))
  if (tab.color) attempt(() => model.setSheetColor(sheet, tab.color))
  if (tab.grid === false) model.setShowGridLines(sheet, false)
}

/** A workbook with what is in a file. The caller frees it. */
export function openModel(file: SheetFile): Model {
  let model: Model
  // All formulas and numbers of a file are in English.
  try {
    model = new Model('Sheet', 'en', file.timezone || 'UTC', 'en')
  } catch {
    model = new Model('Sheet', 'en', 'UTC', 'en')
  }
  model.pauseEvaluation()
  const { theme } = file
  if (theme) attempt(() => model.setTheme({ ...model.getTheme(), ...theme }))
  file.tabs.forEach(({ name }, at) => {
    if (at) model.newSheet()
    attempt(() => model.renameSheet(at, name))
  })
  const scope = (tab?: string) => {
    const at = file.tabs.findIndex(({ name }) => name === tab)
    return at < 0 ? undefined : at
  }
  // Formulas in the cells can use these, and these can use each other.
  for (const { tab, ...name } of file.names ?? [])
    attempt(() => model.newDefinedName({ ...name, scope: scope(tab) }))
  for (const { tab, ...name } of file.functions ?? [])
    attempt(() => model.newNamedFunction({ ...name, scope: scope(tab) }))
  for (const { name, look, includes } of file.styles ?? [])
    attempt(() => {
      // A cell takes the look, and the style takes that of the cell.
      const at = { top: 1, left: 1, bottom: 1, right: 1 }
      paint(model, 0, at, look ?? {})
      const { style } = model.getCellStyle(0, 1, 1)
      model.rangeClearFormatting(0, 1, 1, 1, 1)
      model.createNamedStyle(name, style, includes as Parameters<Model['createNamedStyle']>[2])
    })
  file.tabs.forEach((tab, sheet) => fillTab(model, sheet, tab))
  // Not before, or the last one that shows could not be hidden.
  file.tabs.forEach(({ hidden }, sheet) => hidden && attempt(() => model.hideSheet(sheet)))
  if (file.locale && file.locale !== 'en') attempt(() => model.setLocale(file.locale!))
  const first = file.tabs.findIndex(({ hidden }) => !hidden)
  attempt(() => model.setSelectedSheet(Math.max(first, 0)))
  model.resumeEvaluation()
  model.evaluate()
  // Nobody can undo that the file was opened.
  const fresh = Model.fromBytes(model.toBytes(), 'en')
  model.free()
  return fresh
}
