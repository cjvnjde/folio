import { Model, type Clipboard, type Link } from '@ironcalc/wasm'
import { folded } from '../../lib/text'
import {
  dropImported,
  importFunction,
  importedFiles,
  isImported,
  setImported,
  type Imported,
} from './imports'
import { hasNames, withNames } from './names'
import { openModel } from './openModel'
import { isAddress, linkName, placeAt, tabInFormula, typedLink } from './places'
import { areaOf, cellName, lastColumn, lastRow, rangeAt, rangeName, type Range } from './range'
import { cellsIn } from './scan'
import { readModel, type TabMark } from './readModel'
import { newId, parseSheet, printSheet } from './sheetFile'
import { dateText, nextDates, nextTexts, numberText, timeOf } from './times'
import { isDateFormat, kinds } from './values'

// A sheet that is open. The engine knows cells, formulas and its own steps to undo. What it does not
// know is here: another version that comes from the assistant or from another device, links to
// notes, the values of other files, and dates with all that they say.

/** A workbook of the engine and what only Folio knows about it. */
interface Version {
  model: Model
  /** By the number that the engine gives each tab for good. */
  marks: Map<number, TabMark>
  /** The tabs whose rows or columns moved. Undoing that moves them again. */
  moved: Set<number>
  /** The last row that can have a look as a whole. */
  reach: number
  /** The values of other files that are in it. */
  imported?: Imported
}

interface Watcher {
  /** Something changed that belongs into the file. */
  changed: () => void
  /** Another place is selected, maybe in another tab. */
  looked?: () => void
  /** What shows is not what the component knows about. */
  refresh?: () => void
  /** Whether someone types into a cell. */
  isEditing?: () => boolean
  /** Opens what a link leads to that is not a place in the sheet or an address in the web. */
  follow?: (target: string) => void
  /** Someone wants to change the link of a cell. */
  askLink?: (row: number, column: number) => void
}

type Method = Extract<keyof Model, string>

/** More versions than this are forgotten, since each one is a whole workbook. */
const mostVersions = 30

// What only reads, what only looks somewhere else, and what moves cells. Anything else is a change.
const reads =
  /^(?:get|can|is|check|cycle|format|parse|resolve[CR]|namedFunctionUsage|copy|toBytes|flush|pause|resume|evaluate|clearFocus|setFocusOnOpen|setWindow|setTopLeft|setLanguage|setName$|applyExternal)/
const looks = /^(?:setSelected|on(?!ApplyNamedStyle))/
const moves = /^(?:insert|delete|move)(?:Rows|Columns)$/

/**
 * Where a link to a file leads. The component knows only places in the sheet, and looks for the
 * name of a tab in each one that it follows.
 */
class FileLocation extends String {
  constructor(
    target: string,
    private readonly follow: () => void,
  ) {
    super(target)
  }
  override lastIndexOf() {
    this.follow()
    return -1
  }
}

const tabsOf = (model: Model) => Model.prototype.getWorksheetsProperties.call(model)
const copyOf = (model: Model) => Model.fromBytes(model.toBytes(), 'en')
const rangeOf = (model: Model): Range => {
  const [a, b, c, d] = model.getSelectedView().range
  return { top: Math.min(a, c), left: Math.min(b, d), bottom: Math.max(a, c), right: Math.max(b, d) }
}

function openVersion(text: string): Version {
  const file = parseSheet(text)
  const model = openModel(file)
  const marks = new Map(tabsOf(model).map(({ sheet_id }, at) => [sheet_id, markOf(file.tabs[at])]))
  const rows = file.tabs.flatMap(({ looks = {} }) =>
    Object.keys(looks).flatMap((name) => {
      const range = rangeAt(name)
      return range && range.left === 1 && range.right === lastColumn && range.bottom < lastRow
        ? [range.bottom]
        : []
    }),
  )
  return { model, marks, moved: new Set(), reach: Math.max(1000, ...rows) }
}
const markOf = ({ id, layout }: TabMark): TabMark => ({ id, layout })

export class Book {
  /** The workbook for the component. It stays the same while versions come and go behind it. */
  readonly live: Model
  private versions: Version[]
  private at = 0
  private printed?: string
  /** What someone else made of the file while a cell is being typed. */
  private pending?: string
  /** A copy in which every date is a number. */
  private plain?: Model
  private imported: Imported = new Map()

  constructor(
    text: string,
    readonly watcher: Watcher,
  ) {
    this.versions = [openVersion(text)]
    // It only gets a text of its own with the first change.
    this.printed = text
    const names = Object.getOwnPropertyNames(Model.prototype) as Method[]
    this.live = Object.fromEntries(
      names.map((name) => [name, (...args: unknown[]) => this.call(name, args)]),
    ) as unknown as Model
  }

  private get version() {
    return this.versions[this.at]
  }
  private get model() {
    return this.version.model
  }

  /** What the component asks of the engine, by the name of the method. */
  private call(name: Method, args: unknown[]): unknown {
    const own = this.own[name] as ((...args: unknown[]) => unknown) | undefined
    if (own) return own(...args)
    const run = (model: Model) => (model[name] as (...args: unknown[]) => unknown)(...args)
    if (reads.test(name)) return run(this.model)
    if (looks.test(name)) {
      const result = run(this.model)
      this.looked()
      return result
    }
    if (!moves.test(name)) return this.change(run)
    // Names that follow would be steps of their own.
    if (hasNames(this.live)) this.renew((model) => withNames(model, run))
    else this.change(run)
    this.relayout(args[0] as number)
  }

  /** What is not as in the engine. */
  private readonly own: Partial<Model> = {
    free: () => {},
    undo: () => this.undo(),
    redo: () => this.redo(),
    canUndo: () => this.canUndo,
    canRedo: () => this.canRedo,
    getWorksheetsProperties: () => this.tabs,
    getNamedFunctionList: () =>
      this.model.getNamedFunctionList().filter(({ name }) => name !== importFunction),
    getCellContent: (sheet, row, column) => this.contentAt(sheet, row, column),
    setUserInput: (sheet, row, column, text) => this.type(sheet, row, column, text),
    copyToClipboard: () => this.copy(),
    autoFillRows: (area, to) => this.fill(area, to, 'rows'),
    autoFillColumns: (area, to) => this.fill(area, to, 'columns'),
    newSheet: () => {
      if (!this.hasImports) return this.change((model) => model.newSheet())
      // It belongs in front of the tabs that nobody sees.
      this.renew((model) => {
        dropImported(model)
        model.newSheet()
      })
    },
    getLinks: (sheet) =>
      this.model.getLinks(sheet).map((link) => {
        if (link.type !== 'External' || isAddress(link.target)) return link
        // The component shows the target and follows the location.
        const { row, column, target } = link
        const location = new FileLocation(target, () => this.watcher.follow?.(target))
        return { row, column, type: 'File', target: linkName(target), location } as unknown as typeof link
      }),
    getCellLink: (sheet, row, column) => {
      // Only the dialog of the component reads it, and Folio has its own.
      this.watcher.askLink?.(row, column)
      return this.model.getCellLink(sheet, row, column)
    },
  }

  /** The tabs, without those that hold the values of other files. */
  get tabs() {
    return tabsOf(this.model).filter(({ name }) => !isImported(name))
  }
  private get hasImports() {
    return tabsOf(this.model).some(({ name }) => isImported(name))
  }

  private mark(version: Version, sheet: number) {
    const { sheet_id } = tabsOf(version.model)[sheet]
    let mark = version.marks.get(sheet_id)
    if (!mark) version.marks.set(sheet_id, (mark = { id: newId() }))
    return mark
  }
  private relayout(sheet: number) {
    const { marks, moved } = this.version
    const { sheet_id } = tabsOf(this.model)[sheet]
    // The version before keeps its own.
    marks.set(sheet_id, { ...this.mark(this.version, sheet), layout: newId() })
    moved.add(sheet_id)
    this.printed = undefined
  }
  private replay() {
    const { model, moved, marks } = this.version
    for (const { sheet_id } of tabsOf(model))
      if (moved.has(sheet_id)) marks.set(sheet_id, { ...marks.get(sheet_id)!, layout: newId() })
  }

  /** The text of the file as it is now. */
  text() {
    if (this.pending !== undefined) return this.pending
    const { version } = this
    this.printed ??= printSheet(
      readModel(
        version.model,
        tabsOf(version.model).map((_, sheet) => this.mark(version, sheet)),
        Math.min(version.reach, lastRow - 1),
      ),
    )
    return this.printed
  }

  get canUndo() {
    return this.at > 0 || this.model.canUndo()
  }
  get canRedo() {
    return this.at < this.versions.length - 1 || this.model.canRedo()
  }
  undo() {
    this.take()
    if (this.model.canUndo()) {
      this.model.undo()
      this.replay()
    } else if (this.at > 0) this.at--
    else return
    this.stepped()
  }
  redo() {
    this.take()
    if (this.model.canRedo()) {
      this.model.redo()
      this.replay()
    } else if (this.at < this.versions.length - 1) this.at++
    else return
    this.stepped()
  }
  private stepped() {
    const names = tabsOf(this.model).map(({ name }) => isImported(name))
    // A tab that comes back is after the ones that nobody sees.
    const mixed = names.includes(true) && names.lastIndexOf(false) > names.indexOf(true)
    const isLate = this.version.imported !== this.imported && (this.imported.size > 0 || names.includes(true))
    if (mixed || isLate) this.putImports()
    this.done()
  }

  /** Makes a change that the engine can undo by itself. */
  change<Result>(run: (model: Model) => Result): Result {
    this.take()
    const { version } = this
    const before = rangeOf(version.model)
    const result = run(version.model)
    this.cut()
    for (const { left, right, bottom } of [before, rangeOf(version.model)])
      if (left === 1 && right === lastColumn && bottom < lastRow)
        version.reach = Math.max(version.reach, bottom)
    this.done()
    return result
  }

  /** Makes several changes that are one step to undo. */
  private renew(run: (model: Model) => void) {
    this.take()
    const { version } = this
    const draft = copyOf(version.model)
    let model: Model
    try {
      look(draft, version.model.getSelectedView())
      run(draft)
      // A copy doesn't know the steps before it.
      model = copyOf(draft)
      look(model, draft.getSelectedView())
    } finally {
      draft.free()
    }
    this.push({
      ...version,
      model,
      marks: new Map(version.marks),
      moved: new Set(version.moved),
      imported: undefined,
    })
    this.stepped()
  }

  private push(version: Version) {
    this.cut()
    this.versions.push(version)
    if (this.versions.length > mostVersions) this.versions.shift()!.model.free()
    this.at = this.versions.length - 1
  }
  /** Forgets what could be redone in later versions. */
  private cut() {
    for (const { model } of this.versions.splice(this.at + 1)) model.free()
  }

  private done() {
    this.model.flushSendQueue()
    this.forgetPlain()
    this.printed = undefined
    this.watcher.changed()
  }
  private forgetPlain() {
    this.plain?.free()
    this.plain = undefined
  }

  private looked() {
    this.watcher.looked?.()
    // The component is not done with the cell yet.
    if (this.pending !== undefined)
      setTimeout(() => {
        if (this.watcher.isEditing?.()) return
        this.take()
      })
  }

  /** Changes the text of the file, as a step to undo. */
  edit(change: (text: string) => string) {
    const text = change(this.text())
    if (text === this.text()) return
    const version = openVersion(text)
    this.take()
    keepPlace(this.version, version)
    this.push(version)
    this.stepped()
    this.watcher.refresh?.()
  }

  /** Shows what another device or tab made of the file. Nobody can undo that here. */
  show(text: string) {
    if (text === this.text()) return
    this.pending = text
    // What is being typed then goes into the new version.
    if (!this.watcher.isEditing?.()) this.take()
  }
  private take() {
    const { pending } = this
    if (pending === undefined) return
    this.pending = undefined
    const version = openVersion(pending)
    keepPlace(this.version, version)
    for (const { model } of this.versions) model.free()
    this.versions = [version]
    this.at = 0
    this.forgetPlain()
    this.printed = pending
    if (this.imported.size) this.putImports()
    this.watcher.refresh?.()
  }

  // Cells of other files.

  /** The names of the other files that formulas use. */
  files = () => importedFiles(this.model)
  /** Puts in what these files have now. That is no change of this one. */
  setImported(files: Imported) {
    if (!files.size && !this.imported.size) return
    this.imported = files
    this.putImports()
    this.watcher.refresh?.()
  }
  private putImports() {
    const { version, imported } = this
    const draft = copyOf(version.model)
    const selected = version.model.getSelectedView()
    try {
      draft.pauseEvaluation()
      setImported(draft, imported)
      version.model.applyExternalDiffs(draft.flushSendQueue())
      version.model.evaluate()
    } finally {
      draft.free()
    }
    if (version.model.getSelectedSheet() !== selected.sheet) version.model.setSelectedSheet(selected.sheet)
    version.imported = imported
    version.model.flushSendQueue()
    this.forgetPlain()
  }

  // Dates, times and links in cells.

  private numberAt(sheet: number, row: number, column: number) {
    this.plain ??= (() => {
      const plain = copyOf(this.model)
      plain.pauseEvaluation()
      plain.setLocale('en')
      return plain
    })()
    this.plain.updateRangeStyle({ sheet, row, column, width: 1, height: 1 }, 'num_fmt', 'general')
    return Number(this.plain.getCellContent(sheet, row, column))
  }
  /** The number of a cell that shows as a date or time, and has no formula. */
  private dateAt(sheet: number, row: number, column: number) {
    const { model } = this
    if (model.getCellType(sheet, row, column) !== kinds.number) return
    if (!isDateFormat(model.getCellStyle(sheet, row, column).style.num_fmt)) return
    if (model.getCellContent(sheet, row, column).startsWith('=')) return
    const number = this.numberAt(sheet, row, column)
    return Number.isFinite(number) ? number : undefined
  }
  private contentAt(sheet: number, row: number, column: number) {
    const date = this.dateAt(sheet, row, column)
    return date === undefined
      ? this.model.getCellContent(sheet, row, column)
      : dateText(date, this.model.getLocale())
  }

  private type(sheet: number, row: number, column: number, text: string) {
    const typed = typedLink(text)
    if (typed) {
      const { target, label = linkName(target) } = typed
      return this.change((model) =>
        model.setCellLink(sheet, row, column, { type: 'External', target }, label),
      )
    }
    const time = timeOf(text, this.model.getLocale())
    this.change((model) => {
      const { num_fmt } = model.getCellStyle(sheet, row, column).style
      if (!time || num_fmt === '@') return model.setUserInput(sheet, row, column, text)
      // Typing and the format would be two steps to undo, and a paste is one.
      const before = model.getSelectedView()
      model.setSelectedSheet(sheet)
      model.setSelectedCell(row, column)
      const { range, data } = model.copyToClipboard()
      const cell = data.get(row)!.get(column)!
      cell.text = numberText(time.number, model.getLocale())
      if (!isDateFormat(num_fmt)) cell.style.num_fmt = time.format
      model.pasteFromClipboard(sheet, range, data, false)
      select(model, before)
    })
  }

  /** What goes to the clipboard, where a date is a number and its format says how it looks. */
  private copy(): Clipboard {
    const clipboard = this.model.copyToClipboard()
    const sheet = this.model.getSelectedSheet()
    const locale = this.model.getLocale()
    for (const [row, cells] of clipboard.data)
      for (const [column, cell] of cells) {
        if (!isDateFormat(cell.style.num_fmt)) continue
        const date = this.dateAt(sheet, row, column)
        if (date !== undefined) cell.text = numberText(date, locale)
      }
    return clipboard
  }

  private fill(area: ReturnType<typeof areaOf>, to: number, axis: 'rows' | 'columns') {
    const method = axis === 'rows' ? 'autoFillRows' : 'autoFillColumns'
    const { sheet, row, column, width, height } = area
    const [start, length, lines] = axis === 'rows' ? [row, height, width] : [column, width, height]
    const at = (line: number, place: number): [number, number] =>
      axis === 'rows' ? [place, column + line] : [row + line, place]
    const series = Array.from({ length: Math.min(lines, 1000) }, (_, line) =>
      this.seriesOf(
        sheet,
        Array.from({ length: Math.min(length, 1000) }, (_, i) => at(line, start + i)),
      ),
    )
    if (!series.some(Boolean)) return this.change((model) => model[method](area, to))
    const isBack = to < start
    const [first, last] = isBack ? [to, start - 1] : [start + length, to]
    this.renew((model) => {
      model[method](area, to)
      series.forEach((next, line) => {
        if (!next) return
        for (let place = first; place <= last; place++) {
          const [row, column] = at(line, place)
          const { num_fmt } = model.getCellStyle(sheet, row, column).style
          model.setUserInput(sheet, row, column, next(place - start))
          model.updateRangeStyle({ sheet, row, column, width: 1, height: 1 }, 'num_fmt', num_fmt)
        }
      })
    })
  }
  /** How these cells go on, if the engine doesn't know it. */
  private seriesOf(sheet: number, cells: [row: number, column: number][]) {
    const { model } = this
    const locale = model.getLocale()
    const dates = cells.map(([row, column]) => this.dateAt(sheet, row, column))
    if (dates.every((date) => date !== undefined)) {
      const next = nextDates(dates)
      return (at: number) => numberText(next(at), locale)
    }
    if (cells.length > 1) return
    const [[row, column]] = cells
    const text = model.getCellContent(sheet, row, column)
    if (model.getCellType(sheet, row, column) === kinds.text && !text.startsWith('='))
      return nextTexts(text, locale)
  }

  // Places.

  /** What is selected, such as Sheet1!A1:B2. */
  get place() {
    const { name } = tabsOf(this.model)[this.model.getSelectedSheet()]
    return `${tabInFormula(name)}!${rangeName(rangeOf(this.model))}`
  }
  /** Selects such a place. Tells whether it is there. */
  goTo(place: string) {
    const found = placeAt(
      place,
      this.tabs.map(({ name }) => name),
    )
    if (!found) return false
    const { top, left, bottom, right } = found.range
    this.live.setSelectedSheet(found.tab)
    this.live.setSelectedCell(top, left)
    this.live.setSelectedRange(top, left, bottom, right)
    this.watcher.refresh?.()
    return true
  }
  /** The name of the open tab. */
  get tab() {
    return tabsOf(this.model)[this.model.getSelectedSheet()].name
  }
  select(row: number, column: number) {
    this.live.setSelectedCell(row, column)
    this.live.setSelectedRange(row, column, row, column)
  }
  /** Selects the next cell down. */
  goBelow() {
    const { row, column } = this.model.getSelectedView()
    this.select(Math.min(row + 1, lastRow), column)
  }
  /** What the selected cells show, with a tab between two of them. */
  get selected() {
    const { model } = this
    const sheet = model.getSelectedSheet()
    const { top, left, bottom, right } = rangeOf(model)
    const rows = Array.from({ length: Math.min(bottom - top + 1, 200) }, (_, row) =>
      Array.from({ length: Math.min(right - left + 1, 50) }, (_, column) =>
        model.getFormattedCellValue(sheet, top + row, left + column),
      )
        .join('\t')
        .trimEnd(),
    )
    return rows.join('\n').trim()
  }

  /** The places of the cells that show these words, tab by tab. */
  find(query: string) {
    const words = folded(query.trim())
    if (!words) return []
    return this.tabs.flatMap(({ name, state }, sheet) => {
      if (state !== 'visible') return []
      const found = Array.from(cellsIn(this.model, sheet)).filter(
        ({ text }) => text && folded(text.text).includes(words),
      )
      found.sort((a, b) => a.row - b.row || a.column - b.column)
      return found.map(({ row, column }) => `${tabInFormula(name)}!${cellName(row, column)}`)
    })
  }

  /** The link of the selected cell, as the file has it. */
  get linked() {
    const { sheet, row, column } = this.model.getSelectedView()
    const link = this.model.getCellLink(sheet, row, column)
    return link && (link.type === 'External' ? link.target : `#${link.location}`)
  }

  /** Gives the selected cell a link, or takes it away. */
  link(target: string | undefined, label?: string) {
    const { sheet, row, column } = this.model.getSelectedView()
    if (!target) {
      if (this.model.getCellLink(sheet, row, column))
        this.change((model) => model.deleteCellLink(sheet, row, column))
      return
    }
    const link: Link = target.startsWith('#')
      ? { type: 'Internal', location: target.slice(1) }
      : { type: 'External', target }
    const has = this.model.getFormattedCellValue(sheet, row, column)
    this.change((model) => model.setCellLink(sheet, row, column, link, has ? null : (label ?? null)))
  }

  free() {
    this.forgetPlain()
    for (const { model } of this.versions) model.free()
  }
}

function select(model: Model, { sheet, row, column, range }: ReturnType<Model['getSelectedView']>) {
  model.setSelectedSheet(sheet)
  model.setSelectedCell(row, column)
  model.setSelectedRange(...range)
}

/** The same as `select`, and scrolls there. A copy of a workbook starts at its first tab. */
function look(model: Model, view: ReturnType<Model['getSelectedView']>) {
  select(model, view)
  model.setTopLeftVisibleCell(view.top_row, view.left_column)
}

/** Goes to the same place in another version, if its tab is still there. */
function keepPlace(from: Version, to: Version) {
  const view = from.model.getSelectedView()
  const id = from.marks.get(tabsOf(from.model)[view.sheet].sheet_id)?.id
  const sheet = tabsOf(to.model).findIndex(({ sheet_id }) => to.marks.get(sheet_id)?.id === id)
  if (sheet < 0 || tabsOf(to.model)[sheet].state !== 'visible') return
  look(to.model, { ...view, sheet })
}
