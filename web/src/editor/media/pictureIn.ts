import type { EditorState } from '@codemirror/state'
import { htmlImages } from '../../markdown/htmlImages'
import { linkUrl } from '../../markdown/nodes'
import { linkTarget, resolve } from '../../vault/links'
import type { EditorProps } from '../types'
import { treeTo } from '../text/syntax'

/** Where a note shows a file, such as a picture, if it does. */
export function pictureIn(
  state: EditorState,
  file: string,
  { doc, entries }: Pick<EditorProps, 'doc' | 'entries'>,
) {
  let found: { from: number; to: number } | undefined
  const read = (from: number, to: number) => state.sliceDoc(from, to)
  const isIt = (target: string, wiki: boolean) => {
    const [entry, other] = resolve(target, wiki, doc.path, entries)
    return entry?.id === file && !other
  }
  treeTo(state, state.doc.length).iterate({
    enter({ name, from, to, node }) {
      if (found) return false
      if (name === 'WikiEmbed') {
        if (isIt(linkTarget(read(from + 3, to - 2), true), true)) found = { from, to }
      } else if (name === 'Image') {
        const url = linkUrl(node)
        if (url && isIt(linkTarget(read(url.from, url.to), false), false)) found = { from, to }
      } else if (name === 'HTMLBlock' || name === 'HTMLTag') {
        const image = htmlImages(read(from, to)).find(({ src }) => isIt(src, false))
        if (image) found = { from: from + image.from, to: from + image.to }
      }
    },
  })
  return found
}
