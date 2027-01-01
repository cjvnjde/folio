import type { Model } from '@ironcalc/wasm'

// The engine leaves names where they are when rows and columns move. But it changes the formula
// of a cell, so each name has one in a tab at the end for that time. internal/sheet/edit.go does
// the same.

export const hasNames = (model: Model) =>
  model.getDefinedNameList().length + model.getNamedFunctionList().length > 0

/** Moves rows or columns, and lets the names follow. */
export function withNames(model: Model, move: (model: Model) => void) {
  const names = model.getDefinedNameList()
  const functions = model.getNamedFunctionList()
  const selected = model.getSelectedSheet()
  model.newSheet()
  const sheet = model.getWorksheetsProperties().length - 1
  const all = [...names, ...functions]
  all.forEach(({ formula }, at) => {
    try {
      model.setUserInput(sheet, at + 1, 1, `=${formula.replace(/^=/, '')}`)
    } catch {}
  })
  move(model)
  all.forEach((entry, at) => {
    const formula = model.getCellContent(sheet, at + 1, 1).replace(/^=/, '')
    if (!formula || formula === entry.formula.replace(/^=/, '')) return
    if (at < names.length) model.updateDefinedName(entry.name, entry.scope, { ...entry, formula })
    else model.updateNamedFunction(entry.name, entry.scope, { ...entry, formula })
  })
  model.deleteSheet(sheet)
  model.setSelectedSheet(selected)
}
