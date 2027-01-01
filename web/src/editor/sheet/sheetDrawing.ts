import type { Model } from '@ironcalc/wasm'
import type { Entry } from '../../api'
import { drawTabs, type DrawnTab, type TabOptions } from './drawSheet'
import { startEngine } from './engine'
import { importedFiles, setImported } from './imports'
import { openModel } from './openModel'
import { importsOf } from './otherSheets'
import { linkedFile, sheetsBeside, type Resolve } from './places'
import { cellReader } from './rangeCells'
import type { DrawLink } from './sheet'
import { parseSheet } from './sheetFile'

interface Around {
  path: string
  entries: Entry[]
  find?: Resolve
  read: (entry: Entry) => Promise<string>
}

/** Calculates a sheet, also with the cells that it takes from others. */
async function calculated<Result>(
  text: string,
  { path, entries, find, read }: Around,
  result: (model: Model) => Result,
) {
  const file = parseSheet(text)
  await startEngine()
  const model = openModel(file)
  try {
    const names = importedFiles(model)
    if (names.size)
      setImported(model, await importsOf(names, sheetsBeside(path, entries, find), entries, read))
    model.evaluate()
    return result(model)
  } finally {
    model.free()
  }
}

/** Calculates a sheet and draws its tabs. */
export const drawFile = (
  text: string,
  { link, ...options }: Around & Omit<TabOptions, 'link'> & { link?: DrawLink },
): Promise<DrawnTab[]> =>
  calculated(text, options, (model) =>
    drawTabs(model, {
      ...options,
      link(target, words) {
        const other = linkedFile(target)
        const element = target.startsWith('#') ? undefined : link?.(other ?? target, other !== undefined)
        element?.append(words)
        return element ?? words
      },
    }),
  )

/** Calculates a sheet and gives the cells of some ranges, as JSON. */
export const readRanges = (text: string, ranges: string[], around: Around) =>
  calculated(text, around, (model) => {
    const read = cellReader(model)
    return new Map(ranges.map((range) => [range, JSON.stringify(read(range))]))
  })
