import { EditorState } from '@codemirror/state'
import { markdownSupport } from '../../markdown/grammar'
import { htmlPath, linkedFile } from '../../vault/fileTypes'
import { decodeFragment } from '../../vault/links'
import { LiveData } from '../charts/liveData'
import { readEmbedded } from './gallery'

// The same address can be written in more than one way.
const fileAt = (target: string) => decodeFragment(linkedFile(target))

/**
 * What the interactive HTML of a note needs where another note shows it: the tables and values of
 * its own note, and which HTML files that one embeds.
 */
export function pagesOf(text: string, signal: AbortSignal) {
  let data: LiveData | undefined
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
      data ??= new LiveData({ state: EditorState.create({ doc: text, extensions: markdownSupport }) })
      return data.connect(signal, input)
    },
    /** Whether a file runs. An <img> in the note never makes one run. */
    isPage: (target: string) => htmlPath.test(fileAt(target)) && (files ??= filesIn()).has(fileAt(target)),
  }
}
