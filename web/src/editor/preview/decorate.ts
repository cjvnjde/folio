import { countColumn, type EditorState } from '@codemirror/state'
import { IterMode, type Tree } from '@lezer/common'
import { equationAt } from '../equations/equation'
import { collapsed, FRAME_ROOM, parsed, SectionEnd, SectionToggle, shownSections } from '../folding/folds'
import { shownAlignments } from '../marks/aligned'
import { Hint } from './hints'
import { COLUMN, innerItem, itemColumn } from '../text/lists'
import { blockAt } from '../render/openView'
import { drawNode } from './previewNodes'
import { PreviewRanges, type Drawn, type PreviewHost, type Region } from './previewRanges'
import { SymbolWidget } from './inlineWidgets'
import type { Span } from '../text/textChanges'

// Characters that the title of a collapsible block spells out, being HTML.
const CHARACTERS: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'" }

// Tells which collapsed text holds a position. Ask in document order.
function skipper(folds: readonly Span[]) {
  let i = 0
  return (pos: number) => {
    while (i < folds.length && folds[i].to < pos) i++
    return i < folds.length && folds[i].from <= pos ? folds[i] : null
  }
}

function drawNodes(page: PreviewRanges, folds: readonly Span[]) {
  const { region, revealed } = page
  const skip = skipper(folds)
  // An open equation, view or diagram stays on the page while a long note is parsed again.
  let open: Span | null = null
  const equation = page.live && revealed && equationAt(page.doc, revealed)
  if (equation) {
    open = revealed
    page.render(open.from, open.to, equation.display ? 'math' : 'inlineMath', equation.source)
  } else if (page.live && region.view && !revealed) {
    // A picture is drawn with its text, such as a table or a gallery.
    const block = blockAt(page.doc, region.view)
    if (block) {
      open = region.view
      page.render(open.from, open.to, block.kind, block.source)
    }
  }
  if (open) page.covered = -1
  page.tree.iterate({
    from: region.from,
    to: region.to,
    mode: IterMode.IgnoreMounts,
    enter(ref) {
      const { from, to } = ref
      if (open && from >= open.from && to <= open.to) return false
      if (from < page.covered || from >= to || skip(from)) return false
      return drawNode(page, ref.node)
    },
  })
}

// The buttons of sections, and the frames and titles of collapsible blocks.
function drawSections(page: PreviewRanges) {
  const { doc, region } = page
  let framed = 0
  for (const { section, open } of shownSections(page.state)) {
    const { from, to, line, head, hide, details, code } = section
    if (from > region.to) break
    // The bar of long code is in codeTools.ts.
    if (to < region.from || code) continue
    const button = new SectionToggle(open, !!details)
    const raw = !page.formatted && page.focused(from, to)
    if (!details || raw) page.widget(line, button, -1)
    if (!details) {
      if (from < framed) page.line(line, 'folio-framed')
      continue
    }
    framed = Math.max(framed, to)
    page.line(line, 'folio-details-title')
    if (raw) continue
    if (from < line) page.replace(from, line - 1, undefined, true)
    page.replace(line, details.title, button, false, 'prefix')
    if (head === details.title) page.widget(head, new Hint('Title'), 1)
    for (const code of doc.sliceString(details.title, head).matchAll(/&(lt|gt|amp|quot|#39);/g)) {
      const at = details.title + code.index
      page.replace(at, at + code[0].length, new SymbolWidget('character', CHARACTERS[code[1]]))
    }
    page.replace(head, open ? details.body - 1 : hide - 1)
    if (open) page.replace(details.tail, to, new SectionEnd(), true)
    const inset = details.depth * FRAME_ROOM
    page.take(from, to, { start: details.title, end: open ? details.end : head, inset })
  }
}

// How far lines are moved in, by the list they are in and by collapsible blocks.
function drawIndentation(page: PreviewRanges, folds: readonly Span[]) {
  const { doc, region, tree } = page
  const skip = skipper(folds)
  const last = doc.lineAt(region.to).number
  for (let n = doc.lineAt(region.from).number; n <= last; n++) {
    const line = doc.line(n)
    const fold = skip(line.from)
    if (fold) {
      n = doc.lineAt(fold.to).number
      continue
    }
    if (page.blocks.has(line.from)) continue
    const inset = page.insets.get(line.from)
    if (inset) page.line(line.from, 'folio-inset', `--inset:${inset}px`)
    const space = /^[ \t]*/.exec(line.text)![0].length
    if (space === line.length) continue
    const item = innerItem(tree.resolve(line.from + space, 1))
    if (!item || !/^[ \t]*$/.test(doc.sliceString(doc.lineAt(item.from).from, item.from))) continue
    const column = itemColumn(doc, item)
    const indent = countColumn(line.text, 4, space)
    const first = item.from >= line.from
    const hang = first ? column : Math.min(indent, column)
    page.mark(line.from, line.from + space, 'folio-indent', { style: `width:${indent * COLUMN}em` })
    if (space && first) page.guardIndent(line.from, line.from + space)
    page.line(line.from, 'folio-li', `--li-pad:${column * COLUMN}em;--li-hang:${-hang * COLUMN}em`)
  }
}

// Hides <div align="center|right|left"> / </div> wrapper tags in Live Preview and
// aligns the lines inside.
function drawAlignments(page: PreviewRanges, folds: readonly Span[]) {
  const { doc, region } = page
  const skip = skipper(folds)
  for (const block of shownAlignments(page.state)) {
    if (block.from > region.to) break
    if (block.to < region.from) continue
    const raw = !page.formatted && page.focused(block.from, block.to)
    if (!raw) {
      if (block.from < block.body && !skip(block.from))
        page.replace(block.from, block.body - 1, undefined, true)
      if (block.tail <= block.to && !skip(block.tail)) page.replace(block.tail, block.to, undefined, true)
    }
    if (block.align === 'left') continue
    const start = doc.lineAt(Math.max(region.from, block.body)).number
    const last = doc.lineAt(Math.min(region.to, block.end)).number
    const cls = `folio-align-${block.align}`
    for (let n = start; n <= last; n++) {
      const line = doc.line(n)
      if (skip(line.from) || page.blocks.has(line.from)) continue
      page.line(
        line.from,
        !raw && block.from === 0 && line.from === block.body ? `${cls} folio-first-line` : cls,
      )
    }
  }
}

export function decorate(
  state: EditorState,
  region: Region,
  host: PreviewHost,
  // The tree to read. What is collapsed is drawn as well then.
  whole?: Tree,
): Drawn {
  const folds = whole ? [] : collapsed(state)
  const page = new PreviewRanges(state, region, host, whole ?? parsed(state), !whole)
  drawNodes(page, folds)
  if (page.live) {
    if (!whole) drawSections(page)
    drawAlignments(page, folds)
    drawIndentation(page, folds)
  }
  return page.result()
}
