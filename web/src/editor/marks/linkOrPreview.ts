import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import { enclosing, isTextBlock, linkUrl } from '../../markdown/nodes'
import { hasPreview, imagePath, linkedFile } from '../../vault/fileTypes'
import { decodeFragment, resolve } from '../../vault/links'
import { basename, noteName } from '../../vault/paths'
import { isVideoLink } from '../media/hosted'
import { lineMarkers } from '../text/lists'
import { inMessage, workspace, type Link } from '../text/presentation'
import type { Span } from '../text/textChanges'

// A note shows what is in a file, or a link to it. In the Markdown, the "!" in front of the
// link is the difference.

/** Writes a link in place of what a file shows. */
export function asLink(state: EditorState, { from, to }: Span): TransactionSpec | undefined {
  const isEmbed = (name: string) => name === 'Image' || name === 'WikiEmbed'
  const node = enclosing(syntaxTree(state).resolveInner(from, 1), isEmbed)
  if (!node || node.from !== from || node.to !== to) return
  const changes = [{ from, to: from + 1, insert: '' }]
  if (node.name === 'WikiEmbed') {
    // The width of a picture would be the text of the link.
    const width = /\|\d{1,4}(?:x\d{1,4})?(?=\]\]$)/.exec(state.sliceDoc(from, to))
    if (width) changes.push({ from: from + width.index, to: to - 2, insert: '' })
  } else {
    const [start, end] = node.getChildren('LinkMark')
    const url = linkUrl(node)
    // The preview hides these words. Folio writes the name of a file there, without its ending.
    const label = state.sliceDoc(start.to, end.from)
    const target = url ? state.sliceDoc(url.from, url.to).replace(/^<|>$/g, '') : ''
    const file = basename(decodeFragment(linkedFile(target))) || target
    if (url && (!label.trim() || label === file.replace(/\.[^.]+$/, '')))
      changes.push({
        from: start.to,
        to: end.from,
        insert: noteName(file).replace(/[\\[\]*_`~<>|]/g, '\\$&'),
      })
  }
  const edit = state.changes(changes)
  return {
    changes: edit,
    // With the caret in the link, its actions offer the way back.
    selection: { anchor: edit.mapPos(to, -1) },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.format',
  }
}

/** Whether the note can show what a link leads to. */
export function canPreview(state: EditorState, { from, target, wiki }: Link) {
  if (state.facet(inMessage)) return false
  // Not an address without a text, or a picture that is a link.
  if (!/^\[(?!!\[)/.test(state.sliceDoc(from, from + 3))) return false
  if (/^https?:/i.test(target)) return imagePath.test(linkedFile(target)) || isVideoLink(target)
  const { doc, entries } = state.facet(workspace)!.props()
  const [entry, other] = resolve(target, wiki, doc.path, entries)
  if (!entry || other || entry.id === doc.id) return false
  return entry.kind === 'note' || (entry.kind === 'asset' && hasPreview(entry))
}

const listItem = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/
const blank = (state: EditorState, line: number) => !state.doc.line(line).text.trim()

/** What to write right behind line `after`, which isn't the first, to put media below it. */
function below(state: EditorState, after: number, media: string, next = after + 1) {
  const { doc } = state
  const spaced = next <= doc.lines && !blank(state, next) ? '\n' : ''
  const previous = doc.line(after)
  const item = listItem.exec(previous.text)
  let inList = false,
    header = false
  for (let node = syntaxTree(state).resolveInner(previous.to, -1); node.parent; node = node.parent) {
    if (node.name === 'ListItem') inList = true
    if (node.name === 'Frontmatter') header = true
  }
  if (item) return '\n' + ' '.repeat(item[0].length) + media
  if (inList && previous.text.trim()) return '\n' + /^[ \t]*/.exec(previous.text)![0] + media
  return (!previous.text.trim() || header ? '\n' : '\n\n') + media + spaced
}

/** Shows what a link leads to: in its place, or below a text that it is a part of. */
export function asPreview(state: EditorState, { from, to }: Span): TransactionSpec {
  const { doc } = state
  const line = doc.lineAt(from)
  const [markers] = lineMarkers.exec(line.text)!
  const alone =
    !markers.includes('#') && line.from + markers.length === from && !line.text.slice(to - line.from).trim()
  const common = { annotations: isolateHistory.of('full'), userEvent: 'input.format' }
  if (alone) return { ...common, changes: { from, insert: '!' }, selection: { anchor: to + 1 } }
  // Not in the middle of a paragraph or a quote.
  let end = enclosing(syntaxTree(state).resolveInner(from, 1), isTextBlock)?.to ?? line.to
  for (let node = syntaxTree(state).resolveInner(from, 1); node.parent; node = node.parent)
    if (node.name === 'Blockquote') end = node.to
  const after = doc.lineAt(end)
  const media = '!' + state.sliceDoc(from, to)
  const insert = below(state, after.number, media)
  return {
    ...common,
    changes: { from: after.to, insert },
    selection: { anchor: after.to + insert.indexOf(media) + media.length },
    scrollIntoView: true,
  }
}
