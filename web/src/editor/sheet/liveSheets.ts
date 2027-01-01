import type { Tree } from '@lezer/common'
import type { Text } from '@codemirror/state'
import type { Entry } from '../../api'
import { loadPart } from '../../lib/lazyPart'
import { linkAddress } from '../../markdown/references'
import { linkTarget, resolve } from '../../vault/links'
import { readText } from '../files/textFile'
import type { EditorProps } from '../types'
import { sheetsBeside } from './places'
import type { NewCells } from './setCells'

// The sheets that the HTML of a note can read and write. These are only the ones that the note
// itself shows or links to.

/** The note with the HTML, as it is now. */
export interface Around
  extends Pick<EditorProps, 'entries' | 'assetURL'>, Partial<Pick<EditorProps, 'editAsset'>> {
  path: string
  doc: Text
  tree: Tree
}

interface Watcher {
  sheet: string
  range: string
  tell: (json: string) => void
  last?: string
}
/** The ranges of a file, and the versions of all files that they come from. */
interface Known {
  versions: Map<string, string>
  ranges: Map<string, string>
}
interface Write {
  cells: NewCells
  saved: Promise<void>
}

const limits = { cells: 1000, text: 16_384 }
/** Changes that come closer together are saved at once, such as those of a slider. */
const pause = 400

/** The files that a note shows or links to. */
function linked({ doc, tree, path, entries }: Around) {
  const files = new Set<string>()
  tree.iterate({
    enter({ name, from, to, node }) {
      const wiki = name === 'Wiki' || name === 'WikiEmbed'
      if (!wiki && name !== 'Link' && name !== 'Image') return
      const written = wiki
        ? doc.sliceString(from + (name === 'Wiki' ? 2 : 3), to - 2)
        : linkAddress(tree, doc, node)
      for (const { id } of resolve(linkTarget(written ?? '', wiki), wiki, path, entries)) files.add(id)
    },
  })
  return files
}

function checked(cells: unknown): NewCells {
  const list = typeof cells === 'object' && cells && !Array.isArray(cells) ? Object.entries(cells) : undefined
  if (!list || list.length > limits.cells)
    throw new Error(`Expected up to ${limits.cells} cells, such as { B2: 5 }.`)
  for (const [place, value] of list) {
    const fits =
      value === null ||
      ['number', 'boolean'].includes(typeof value) ||
      (typeof value === 'string' && value.length <= limits.text)
    if (!fits) throw new Error(`The value for ${place} is not a number, a short text, true, false or null.`)
  }
  return Object.fromEntries<NewCells[string]>(list)
}

export class LiveSheets {
  private readonly watchers = new Set<Watcher>()
  private readonly known = new Map<string, Known>()
  private readonly writes = new Map<string, Write>()
  private timer?: ReturnType<typeof setTimeout>
  private turn = 0

  constructor(
    private readonly around: () => Around | undefined,
    /** Hears which files the HTML reads, to look again when one of them changes. */
    private readonly uses?: (id: string) => void,
  ) {}

  /** Tells what a range has, soon and then after each change, until it is stopped. */
  watch(sheet: string, range: string, tell: (json: string) => void) {
    const watcher: Watcher = { sheet, range, tell }
    this.watchers.add(watcher)
    this.check()
    return () => void this.watchers.delete(watcher)
  }

  /** Looks again, after the note or a file has changed. */
  check() {
    if (!this.watchers.size || this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.tell()
    }, 32)
  }

  private find(around: Around, sheet: string, files = linked(around)) {
    const [entry] = sheetsBeside(around.path, around.entries)(sheet)
    return entry && files.has(entry.id) ? entry : undefined
  }

  private async tell() {
    const around = this.around()
    if (!around) return
    const turn = ++this.turn
    const files = linked(around)
    const byFile = new Map<Entry | undefined, Watcher[]>()
    for (const watcher of this.watchers) {
      const entry = this.find(around, watcher.sheet, files)
      byFile.set(entry, [...(byFile.get(entry) ?? []), watcher])
    }
    await Promise.all(
      Array.from(byFile, async ([entry, watchers]) => {
        const ranges =
          entry && (await this.read(around, entry, [...new Set(watchers.map(({ range }) => range))]))
        if (turn !== this.turn) return
        for (const watcher of watchers) {
          const value = ranges?.get(watcher.range) ?? 'null'
          if (watcher.last === value || !this.watchers.has(watcher)) continue
          watcher.last = value
          watcher.tell(value)
        }
      }),
    )
  }

  private async read(around: Around, entry: Entry, ranges: string[]) {
    const { entries, assetURL } = around
    const known = this.known.get(entry.id)
    const isSame = ([id, hash]: [string, string]) => entries.find((one) => one.id === id)?.hash === hash
    if (known && Array.from(known.versions).every(isSame) && ranges.every((range) => known.ranges.has(range)))
      return known.ranges
    const versions = new Map<string, string>()
    const read = ({ id, hash }: Entry) => {
      versions.set(id, hash)
      this.uses?.(id)
      return readText(id, assetURL, new AbortController().signal)
    }
    try {
      const { readRanges } = await loadPart(import('./sheetDrawing'))
      const found = await readRanges(await read(entry), ranges, { path: entry.path, entries, read })
      this.known.set(entry.id, { versions, ranges: found })
      return found
    } catch {
      // A file that is no sheet, or that is not there without a connection.
      this.known.delete(entry.id)
    }
  }

  /** Writes values into cells, and waits until they are saved. */
  async set(sheet: string, cells: unknown) {
    const added = checked(cells)
    const around = this.around()
    const entry = around && this.find(around, sheet)
    if (!entry) throw new Error(`This note shows no sheet "${sheet}", and has no link to one.`)
    const { editAsset } = around
    if (!editAsset) throw new Error('This sheet can only be read here.')
    const waiting = this.writes.get(entry.id)
    if (waiting) {
      Object.assign(waiting.cells, added)
      return waiting.saved
    }
    const write: Write = {
      cells: added,
      saved: new Promise((resolve) => setTimeout(resolve, pause)).then(async () => {
        this.writes.delete(entry.id)
        const { setCells } = await loadPart(import('./setCells'))
        await editAsset(entry.id, async (text) => setCells(text, write.cells))
      }),
    }
    this.writes.set(entry.id, write)
    return write.saved
  }

  stop() {
    clearTimeout(this.timer)
    this.watchers.clear()
  }
}
