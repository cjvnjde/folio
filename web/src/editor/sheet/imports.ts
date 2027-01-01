import { Model, getTokens, type NamedFunctionInput } from '@ironcalc/wasm'
import { areaOf, cover, lastColumn } from './range'
import { cellsIn } from './scan'
import { kinds, typed } from './values'

// IMPORTRANGE("Budget.sheet", "Sheet1!A1:B9") gives cells of another sheet, as in Google Sheets.
// The values of the other file are in tabs at the end of this workbook that nobody sees, and a
// function finds them there. So SUMIF or VLOOKUP can use them like any other range.

export const importFunction = 'IMPORTRANGE'
const prefix = '~folio'
const index = prefix
/** Whether a tab has the values of another file. It is not a part of this one. */
export const isImported = (tab: string) => tab.startsWith(prefix)

const source: NamedFunctionInput = {
  name: importFunction,
  hidden: true,
  description: 'Gives cells of another sheet in Folio',
  parameters: [{ name: 'file' }, { name: 'range' }],
  // The first part looks up which tab has the one that the range names, or the first one.
  formula:
    `=INDIRECT(VLOOKUP(file&"|"&SUBSTITUTE(IFERROR(LEFT(range,FIND("!",range)-1),""),"'",""),` +
    `'${index}'!$A$1:$B$9999,2,FALSE)&MID(range,IFERROR(FIND("!",range),0)+1,99))`,
}

/** The values of a tab of another file, by row and column. */
export interface ImportedTab {
  name: string
  cells: [row: number, column: number, value: string | number | boolean][]
}
/** The tabs of the files that the formulas name. One without tabs could not be read. */
export type Imported = Map<string, ImportedTab[]>

/** The names of the files that the formulas of a workbook use. */
export function importedFiles(model: Model) {
  const files = new Set<string>()
  const tabs = Model.prototype.getWorksheetsProperties.call(model)
  tabs.forEach(({ name }, sheet) => {
    if (isImported(name)) return
    for (const formula of formulasOf(model, sheet)) {
      if (!/importrange/i.test(formula)) continue
      const tokens = getTokens(formula)
      tokens.forEach(({ token }, at) => {
        if (typeof token !== 'object' || !('Ident' in token) || token.Ident.toUpperCase() !== importFunction)
          return
        const first = tokens[at + 2]?.token
        if (typeof first !== 'object') return
        if ('String' in first) files.add(first.String)
        // The name can be in a cell.
        if ('Reference' in first) {
          const { sheet: other, row, column } = first.Reference
          const from = other ? tabs.findIndex(({ name }) => name === other) : sheet
          if (from >= 0) files.add(model.getFormattedCellValue(from, row, column))
        }
      })
    }
  })
  files.delete('')
  return files
}

function* formulasOf(model: Model, sheet: number) {
  for (let column = 1; column <= lastColumn; column++)
    for (const row of model.getRowsWithData(sheet, column)) {
      const content = model.getCellContent(sheet, row, column)
      if (content.startsWith('=')) yield content
    }
}

/** What all cells of a workbook give, without their formats. */
export function valuesOf(model: Model): ImportedTab[] {
  const plain = Model.fromBytes(model.toBytes(), 'en')
  try {
    plain.pauseEvaluation()
    plain.setLocale('en')
    return Model.prototype.getWorksheetsProperties.call(plain).flatMap(({ name }, sheet) => {
      if (isImported(name)) return []
      const cells = Array.from(cellsIn(plain, sheet))
      // The engine gives a number only in a format. This one has all digits that it knows.
      const numbers = cells.flatMap(({ row, column, text }): [number, number, string][] =>
        text?.cell_type === kinds.number ? [[row, column, '']] : [],
      )
      for (const [range] of cover(numbers))
        plain.updateRangeStyle(areaOf(sheet, range), 'num_fmt', '0.00000000000000E+00')
      return [
        {
          name,
          cells: cells.flatMap(({ row, column, text }): ImportedTab['cells'] => {
            if (!text) return []
            const { cell_type: kind, text: shown } = text
            if (kind === kinds.number)
              return [[row, column, Number(plain.getFormattedCellValue(sheet, row, column))]]
            return [[row, column, kind === kinds.boolean ? shown === 'TRUE' : shown]]
          }),
        },
      ]
    })
  } finally {
    plain.free()
  }
}

/** Takes out the values of other files. */
export function dropImported(model: Model) {
  const tabs = Model.prototype.getWorksheetsProperties.call(model)
  for (let at = tabs.length - 1; at >= 0; at--) if (isImported(tabs[at].name)) model.deleteSheet(at)
}

/** Puts the values of other files into a workbook, in place of those from before. */
export function setImported(model: Model, files: Imported) {
  dropImported(model)
  const tabs = () => Model.prototype.getWorksheetsProperties.call(model)
  const own = tabs().length
  if (model.getNamedFunctionList().some(({ name }) => name === importFunction))
    model.deleteNamedFunction(importFunction)
  const add = (name: string) => {
    model.newSheet()
    const at = tabs().length - 1
    model.renameSheet(at, name)
    return at
  }
  const list = add(index)
  // It names the tab before.
  model.newNamedFunction(source)
  let row = 0
  const text = (column: number, words: string) => model.setUserInput(list, row, column, `'${words}`)
  for (const [file, others] of files)
    others.forEach(({ name, cells }, at) => {
      const tab = `${prefix}${row + 1}`
      const sheet = add(tab)
      for (const [row, column, value] of cells)
        model.setUserInput(
          sheet,
          row,
          column,
          typeof value === 'string' && !/^#[A-Z/0!?]+$/.test(value) ? `'${value}` : typed(value),
        )
      // A range without a tab means the first one.
      for (const named of at ? [name] : ['', name]) {
        row++
        text(1, `${file}|${named.replaceAll("'", '')}`)
        text(2, `'${tab}'!`)
      }
    })
  for (let at = own; at < tabs().length; at++) model.hideSheet(at)
}
