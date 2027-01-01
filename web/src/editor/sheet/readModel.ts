import { Model, type CellStyle, type DefinedName, type NamedFunction } from '@ironcalc/wasm'
import { importFunction, isImported } from './imports'
import { joined, lookOf, ruleLook, withLink } from './look'
import { cellName, columnName, cover, isIn, lastColumn, lastRow, rangeName, type Range } from './range'
import { cellsIn } from './scan'
import { sides, type Look, type Rule, type SheetFile, type Size, type Tab, type Value } from './sheetFile'
import { isDateFormat, kinds, momentOf, numberValue, textCheck } from './values'

/** What only Folio knows about a tab. */
export interface TabMark {
  id: string
  layout?: string
}

/** The theme of a new sheet. The file names another one. */
let usualTheme: string | undefined
const themeOf = (model: Model) => {
  usualTheme ??= JSON.stringify(new Model('theme', 'en', 'UTC', 'en').getTheme())
  const theme = model.getTheme()
  return JSON.stringify(theme) === usualTheme ? undefined : ({ ...theme } as Record<string, string>)
}

const key = (look: Look) => JSON.stringify(look)
const none = key({})

/** Joins neighbors that have the same value, and leaves out those without one. */
function runs<T>(values: Iterable<[at: number, value: T]>, same = (a: T, b: T) => a === b) {
  const found: { first: number; last: number; value: T }[] = []
  for (const [at, value] of values) {
    const last = found.at(-1)
    if (last && last.last === at - 1 && same(last.value, value)) last.last = at
    else found.push({ first: at, last: at, value })
  }
  return found
}

type Axis = 'rows' | 'columns'
function sizes(model: Model, sheet: number, axis: Axis) {
  const read = () => (axis === 'rows' ? model.getRowSizes(sheet) : model.getColumnSizes(sheet))
  const hidden = read().runs.filter(({ size }) => size === 0)
  // The engine still knows how large they were.
  for (const { first, last } of hidden)
    if (axis === 'rows') model.setRowsHidden(sheet, first, last, false)
    else model.setColumnsHidden(sheet, first, last, false)
  const { default_size: usual, runs: shown } = read()
  const all = new Map<number, Size>()
  const isLong = ({ first, last }: { first: number; last: number }) => last - first > 10_000
  const name = (first: number, last: number) => {
    const end = (at: number) => (axis === 'rows' ? String(at) : columnName(at))
    return first === last ? end(first) : `${end(first)}:${end(last)}`
  }
  const sizes: [number, string, Size][] = []
  const rounded = (size: number) => Math.round(size * 100) / 100
  for (const run of shown) {
    if (rounded(run.size) === rounded(usual)) continue
    if (isLong(run)) sizes.push([run.first, name(run.first, run.last), rounded(run.size)])
    else for (let at = run.first; at <= run.last; at++) all.set(at, rounded(run.size))
  }
  for (const run of hidden)
    if (isLong(run)) sizes.push([run.first, name(run.first, run.last), { hidden: true }])
    else
      for (let at = run.first; at <= run.last; at++) {
        const size = all.get(at) as number | undefined
        all.set(at, size ? { size, hidden: true } : { hidden: true })
      }
  const sorted = Array.from(all).sort(([a], [b]) => a - b)
  for (const { first, last, value } of runs(sorted, (a, b) => JSON.stringify(a) === JSON.stringify(b)))
    sizes.push([first, name(first, last), value])
  sizes.sort(([a], [b]) => a - b)
  return Object.fromEntries(sizes.map(([, name, size]) => [name, size]))
}

/** The looks of whole rows or columns, by their number. */
function lineLooks(model: Model, sheet: number, axis: Axis, count: number) {
  // Nothing else reaches the last cell of a row or column.
  const { styles, style_indices } =
    axis === 'rows'
      ? model.getCellsBlock(sheet, 1, lastColumn, 1, count)
      : model.getCellsBlock(sheet, lastRow, 1, count, 1)
  const looks = styles.map(({ style }) => lookOf(style))
  const found = new Map<number, Look>()
  style_indices.forEach((style, at) => {
    if (key(looks[style]) !== none) found.set(at + 1, looks[style])
  })
  return found
}

const opposite = { top: 'bottom', right: 'left', bottom: 'top', left: 'right' } as const
/**
 * The engine gives a line between two cells to both of them. One is enough in the file: a cell has
 * no lines if all of them belong to its neighbors, which have more of them, or something in them.
 */
function echoes(at: (row: number, column: number) => { look: Look; filled: boolean } | undefined) {
  return (row: number, column: number): Look => {
    const cell = at(row, column)!
    const { border, ...rest } = cell.look
    if (!border) return cell.look
    const weight = ({ look, filled }: { look: Look; filled: boolean }) =>
      Object.keys(look.border ?? {}).length * 4 +
      (filled ? 2 : 0) +
      (Object.keys(look).length > (look.border ? 1 : 0) ? 1 : 0)
    const own = sides.some((side) => {
      if (!border[side]) return false
      const beside =
        side === 'top' || side === 'bottom'
          ? at(row + (side === 'top' ? -1 : 1), column)
          : at(row, column + (side === 'left' ? -1 : 1))
      if (beside?.look.border?.[opposite[side]] !== border[side]) return true
      const more = weight(beside) - weight(cell)
      return more < 0 || (more === 0 && (side === 'bottom' || side === 'right'))
    })
    return own ? cell.look : rest
  }
}

function rulesOf(model: Model, sheet: number): Rule[] {
  return model.getConditionalFormattingList(sheet).map(({ index, range, cf_rule }) => {
    const { dxf_id: _, ...rule } = cf_rule as typeof cf_rule & { dxf_id?: number }
    const look = ruleLook(model.getDxfForConditionalFormatting(sheet, index) ?? {})
    return { range, ...rule, ...(key(look) === none ? {} : { look }) }
  })
}

function readTab(
  model: Model,
  raw: Model,
  sheet: number,
  mark: TabMark,
  reach: number,
  isSafe: (text: string) => boolean,
): Tab {
  const { name, color, state } = model.getWorksheetsProperties()[sheet]
  const filter = model.getAutoFilter(sheet)
  const columns = sizes(raw, sheet, 'columns')
  const rows = sizes(raw, sheet, 'rows')
  const columnLooks = lineLooks(raw, sheet, 'columns', lastColumn)
  const looks = new Map<string, Look>()
  const known = (style: CellStyle) => {
    const name = JSON.stringify(style)
    const look = looks.get(name) ?? lookOf(style)
    looks.set(name, look)
    return look
  }
  const all = Array.from(cellsIn(raw, sheet), ({ text, ...cell }) => ({ ...cell, kind: text?.cell_type }))
  const byCell = new Map(all.map((cell) => [cell.row * lastColumn + cell.column - 1, cell]))
  const withoutEchoes = echoes((row, column) => {
    const cell = byCell.get(row * lastColumn + column - 1)
    return cell && { look: known(cell.style), filled: cell.kind !== undefined }
  })
  const bottom = all.reduce((last, { row }) => Math.max(last, row), reach)
  const rowLooks = lineLooks(raw, sheet, 'rows', Math.min(bottom, lastRow - 1))
  const bases = new Map<string, Look>()
  // Most cells are on neither of them, and the others on the same ones.
  function baseLook(row: Look = {}, column: Look = {}) {
    const name = key(row) + key(column)
    const look = bases.get(name) ?? joined(column, row)
    bases.set(name, look)
    return look
  }
  const links = new Map<number, [string, string]>()
  for (const { row, column, dynamic, ...link } of raw.getLinks(sheet))
    if (!dynamic)
      links.set(row * lastColumn + column - 1, [
        cellName(row, column),
        link.type === 'External' ? link.target : `#${link.location}`,
      ])

  // A date comes as it looks, and a text with its apostrophe. Without a format, both are plain.
  const dressed = all.flatMap(({ row, column, style }): [number, number, string][] =>
    style.quote_prefix || isDateFormat(style.num_fmt) ? [[row, column, '']] : [],
  )
  for (const [{ top, left, bottom, right }] of cover(dressed))
    raw.rangeClearFormatting(sheet, top, left, bottom, right)
  const cells: [number, string, Value][] = []
  const arrays: Record<string, string> = {}
  const filled: Range[] = []
  const own: [number, number, string][] = []
  for (const { row, column, kind, style } of all) {
    const look = withoutEchoes(row, column)
    const at = row * lastColumn + column - 1
    let base = baseLook(rowLooks.get(row), columnLooks.get(column))
    let value: Value | undefined
    if (kind !== undefined && !filled.some((range) => isIn(range, row, column))) {
      const content = raw.getCellContent(sheet, row, column)
      if (style.quote_prefix) value = `'${content}`
      else if (content.startsWith('=')) value = content
      else if (kind === kinds.number) value = numberValue(content, style.num_fmt)
      else if (kind === kinds.boolean) value = content === 'TRUE'
      else if (kind === kinds.text && !isSafe(content)) value = `'${content}`
      else value = content
      if (!style.quote_prefix && content.startsWith('=')) {
        const shape = raw.getCellArrayStructure(sheet, row, column)
        if (typeof shape === 'object') {
          const [width, height] =
            'ArrayAnchor' in shape
              ? shape.ArrayAnchor
              : 'DynamicAnchor' in shape
                ? shape.DynamicAnchor
                : [1, 1]
          const range = { top: row, left: column, bottom: row + height - 1, right: column + width - 1 }
          // What it fills in is no content.
          filled.push(range)
          if ('ArrayAnchor' in shape) {
            arrays[rangeName(range)] = content
            value = undefined
          }
        }
      }
      if (value !== undefined && value !== '') cells.push([at, cellName(row, column), value])
    }
    let shown = look
    // A date or a time looks like one by itself.
    if (look.format && !base.format && typeof value === 'string' && momentOf(value)?.format === look.format) {
      const { format: _, ...rest } = look
      shown = rest
    }
    if (links.has(at)) base = withLink(base)
    if (key(shown) !== key(base)) own.push([row, column, key(shown)])
  }
  cells.sort(([a], [b]) => a - b)

  const lines = (axis: Axis, looks: Map<number, Look>) =>
    runs(Array.from(looks, ([at, look]): [number, string] => [at, key(look)])).map(
      ({ first, last, value }): [string, Look] => [
        rangeName(
          axis === 'rows'
            ? { top: first, bottom: last, left: 1, right: lastColumn }
            : { left: first, right: last, top: 1, bottom: lastRow },
        ),
        JSON.parse(value) as Look,
      ],
    )
  const frozenRows = model.getFrozenRowsCount(sheet)
  const frozenColumns = model.getFrozenColumnsCount(sheet)
  return {
    id: mark.id,
    name,
    layout: mark.layout,
    color: color && model.resolveColor(color).toLowerCase(),
    hidden: state === 'visible' ? undefined : true,
    grid: model.getShowGridLines(sheet) ? undefined : false,
    frozenRows: frozenRows || undefined,
    frozenColumns: frozenColumns || undefined,
    columns,
    rows,
    merged: model
      .getMergedCells(sheet)
      .map(({ row, column, width, height }) =>
        rangeName({ top: row, left: column, bottom: row + height - 1, right: column + width - 1 }),
      ),
    cells: Object.fromEntries(cells.map(([, name, value]) => [name, value])),
    arrays,
    links: Object.fromEntries(
      Array.from(links)
        .sort(([a], [b]) => a - b)
        .map(([, link]) => link),
    ),
    looks: Object.fromEntries([
      ...lines('columns', columnLooks),
      ...lines('rows', rowLooks),
      ...cover(own).map(([range, look]): [string, Look] => [rangeName(range), JSON.parse(look) as Look]),
    ]),
    rules: rulesOf(model, sheet),
    filter: filter && { ...filter },
  }
}

/** What the file has of a workbook. `reach` is the last row that can have a look as a whole. */
export function readModel(model: Model, marks: TabMark[], reach = 1000): SheetFile {
  const raw = Model.fromBytes(model.toBytes(), 'en')
  const check = textCheck()
  try {
    raw.pauseEvaluation()
    // Formulas and numbers are the same in every language.
    raw.setLocale('en')
    const tabs = Model.prototype.getWorksheetsProperties.call(model)
    // Rows that only a filter hides are not hidden, and what a rule colors has no such look.
    let ruled = false
    tabs.forEach((_, sheet) => {
      if (raw.getAutoFilter(sheet)) raw.deleteAutoFilter(sheet)
      for (let left = raw.getConditionalFormattingList(sheet).length; left > 0; left--) {
        raw.deleteConditionalFormatting(sheet, 0)
        ruled = true
      }
    })
    // They are on the cells until the next time that everything is calculated.
    if (ruled) {
      raw.resumeEvaluation()
      raw.evaluate()
      raw.pauseEvaluation()
    }
    const scoped = <Named extends DefinedName | NamedFunction>({ scope, ...named }: Named) =>
      JSON.parse(
        JSON.stringify({
          ...named,
          tab: scope === undefined || scope === null ? undefined : tabs[scope]?.name,
        }),
      ) as NonNullable<SheetFile['names']>[number]
    const builtIn = new Set(
      model
        .getBuiltinNamedStyles()
        .map(({ name }) => name.toLowerCase())
        .concat('normal'),
    )
    return {
      type: 'folio-sheet',
      version: 1,
      locale: model.getLocale(),
      timezone: model.getTimezone(),
      theme: themeOf(model),
      names: raw.getDefinedNameList().map(scoped),
      functions: raw
        .getNamedFunctionList()
        .filter(({ name }) => name !== importFunction)
        .map(scoped),
      styles: model
        .getNamedStyleList()
        .filter((name) => !builtIn.has(name.toLowerCase()))
        .map((name) => ({
          name,
          look: lookOf(model.getNamedStyle(name)),
          includes: model.getNamedStyleIncludes(name),
        })),
      tabs: tabs.flatMap(({ name }, sheet) =>
        isImported(name) ? [] : [readTab(model, raw, sheet, marks[sheet], reach, check.isSafe)],
      ),
    }
  } finally {
    raw.free()
    check.end()
  }
}
