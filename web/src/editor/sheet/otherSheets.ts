import type { Entry } from '../../api'
import { importedFiles, setImported, valuesOf, type Imported, type ImportedTab } from './imports'
import { openModel } from './openModel'
import { sheetsBeside, type FindSheets } from './places'
import { parseSheet } from './sheetFile'

// The values of other files for IMPORTRANGE. A file is found by its name or path, like the target
// of a link in a note, and the ending can stay out.

type Read = (entry: Entry) => Promise<string>
const known = new Map<string, { text: string; tabs: ImportedTab[] }>()

/** What the cells of a file have, with those that it takes from others. */
async function valuesIn(entry: Entry, entries: Entry[], read: Read, trail: string[]): Promise<ImportedTab[]> {
  // It is always read, so that whoever reads knows every file that the values come from.
  const text = await read(entry)
  const last = known.get(entry.id)
  if (last?.text === text) return last.tabs
  const model = openModel(parseSheet(text))
  try {
    const names = importedFiles(model)
    if (names.size) {
      const find = sheetsBeside(entry.path, entries)
      setImported(model, await importsOf(names, find, entries, read, [...trail, entry.id]))
      model.evaluate()
    }
    const tabs = valuesOf(model)
    // Others can change without this one.
    if (!names.size) known.set(entry.id, { text, tabs })
    return tabs
  } finally {
    model.free()
  }
}

/** The values of the files that formulas name. One that is missing or leads back has none. */
export async function importsOf(
  names: Iterable<string>,
  find: FindSheets,
  entries: Entry[],
  read: Read,
  trail: string[] = [],
): Promise<Imported> {
  const files: Imported = new Map()
  for (const name of names) {
    const [entry, other] = find(name)
    const isThere = entry && !other && !trail.includes(entry.id) && trail.length < 5
    files.set(name, isThere ? await valuesIn(entry, entries, read, trail).catch(() => []) : [])
  }
  return files
}
