import { EditorState } from '@codemirror/state'
import type { Entry } from '../../api'
import { markdownSupport } from '../../markdown/grammar'
import { htmlPath, linkedFile } from '../../vault/fileTypes'
import { decodeFragment } from '../../vault/links'
import { LiveData } from '../charts/liveData'
import { LiveSheets, type Around } from '../sheet/liveSheets'
import { readEmbedded } from './gallery'

// The same address can be written in more than one way.
const fileAt = (target: string) => decodeFragment(linkedFile(target))

/**
 * What the interactive HTML of a note needs where another note shows it: the tables, sheets and
 * values of its own note, and which HTML files that one embeds.
 */
export function pagesOf(
  text: string,
  signal: AbortSignal,
  around?: Omit<Around, 'doc' | 'tree'>,
  follow?: (id: string, changed: (entries: Entry[]) => void) => void,
) {
  let data: LiveData | undefined
  function open() {
    const state = EditorState.create({ doc: text, extensions: markdownSupport })
    const tree = markdownSupport.language.parser.parse(text)
    let entries = around?.entries ?? []
    const again = (now: Entry[]) => {
      entries = now
      sheets.check()
    }
    const sheets = new LiveSheets(
      () => around && { ...around, entries, doc: state.doc, tree },
      (id) => follow?.(id, again),
    )
    signal.addEventListener('abort', () => sheets.stop(), { once: true })
    return new LiveData({ state }, sheets)
  }
  let files: Set<string> | undefined
  function filesIn() {
    const { doc } = EditorState.create({ doc: text })
    const tree = markdownSupport.language.parser.parse(text)
    const found = new Set<string>()
    tree.iterate({
      enter({ name, node }) {
        if (name === 'Image' || name === 'WikiEmbed') found.add(fileAt(readEmbedded(tree, doc, node).target))
      },
    })
    return found
  }
  return {
    connectData: (input?: string) => {
      data ??= open()
      return data.connect(signal, input)
    },
    /** Whether a file runs. An <img> in the note never makes one run. */
    isPage: (target: string) => htmlPath.test(fileAt(target)) && (files ??= filesIn()).has(fileAt(target)),
  }
}
