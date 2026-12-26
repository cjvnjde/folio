import {
  RangeSet,
  StateEffect,
  StateField,
  type EditorState,
  type Range,
  type Transaction,
} from '@codemirror/state'
import { invertedEffects } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { Decoration, EditorView, gutter, GutterMarker } from '@codemirror/view'
import type { Thread } from '../../api'
import type { EditorProps } from '../types'
import type { SourceRange } from '../../markdown/passages'
import { anchor, matches } from '../../markdown/passages'
import { isImageReference } from '../media/imageReference'
import { buffer } from '../text/buffer'

export const updateThreads = StateEffect.define<Thread[]>()

// Preserve selections when the browser transfers its native selection to
// the chat input. These decorations never enter the document or undo stack.
export const markPassages = StateEffect.define<SourceRange[]>()
const passageStyle = Decoration.mark({ class: 'folio-passage' })
export const passageHighlights = StateField.define({
  create: () => Decoration.none,
  update(previous, tr) {
    for (const effect of tr.effects)
      if (effect.is(markPassages)) {
        const source = tr.state.field(buffer)
        return Decoration.set(
          effect.value
            .filter((r) => matches(source.text, r) && r.from < r.to)
            .map((r) => passageStyle.range(source.cm(r.from), source.cm(r.to))),
          true,
        )
      }
    return tr.docChanged ? Decoration.none : previous
  },
  provide: (field) => EditorView.decorations.from(field),
})

const widgetHistory = StateEffect.define<'grid' | 'comment'>()
export const rememberWidgetEdit = invertedEffects.of((tr) => {
  if (tr.isUserEvent('input.table')) return [widgetHistory.of('grid')]
  if (tr.isUserEvent('input.ai.thread')) return [widgetHistory.of('comment')]
  return tr.effects.filter((e) => e.is(widgetHistory))
})

function wholeTable(state: EditorState, from: number, to: number) {
  let node = syntaxTree(state).resolve(from, 1)
  while (node.parent && node.name !== 'Table') node = node.parent
  return node.name === 'Table' && node.from === from && node.to === to
}

// Follow grid edits and undo/redo of scoped AI edits only when the widget
// is verifiable on both sides. Leave partial quotes and remote edits to
// the normal thread mapper. Never infer identity from similar content.
export function widgetThreads(tr: Transaction, doc: EditorProps['doc']) {
  const kind = tr.isUserEvent('input.table') ? 'grid' : tr.effects.find((e) => e.is(widgetHistory))?.value
  if (!tr.docChanged || !kind) return []
  const before = tr.startState.field(buffer),
    after = tr.state.field(buffer)
  if (doc.text !== before.text) return []
  const updated: Thread[] = []
  for (const thread of doc.threads) {
    if (thread.status !== 'open' || !matches(before.text, thread)) continue
    const start = before.cm(thread.from),
      end = before.cm(thread.to)
    if (!tr.changes.touchesRange(start, end)) continue
    const a = tr.changes.mapPos(start, -1),
      b = tr.changes.mapPos(end, 1)
    const from = after.raw(a),
      to = after.raw(b),
      quote = after.text.slice(from, to)
    if (quote === thread.quote || !quote) continue
    if (wholeTable(tr.startState, start, end)) {
      if (!wholeTable(tr.state, a, b)) continue
    } else {
      if (kind !== 'comment' || !isImageReference(thread.quote) || !isImageReference(quote)) continue
      // An image edit replaces only the link destination inside the tag.
      let contained = true
      tr.changes.iterChangedRanges((x, y) => {
        if (x <= start || y >= end) contained = false
      })
      if (!contained) continue
    }
    updated.push({
      ...thread,
      ...anchor({ ...doc, text: after.text }, { from, to, quote }),
      updatedAt: new Date().toISOString(),
    })
  }
  return updated
}

class Discussion extends GutterMarker {
  constructor(
    readonly items: Thread[],
    readonly open: EditorProps['onThread'],
  ) {
    super()
  }
  override eq(other: Discussion) {
    return other.items.length === this.items.length && this.items.every((item, i) => item === other.items[i])
  }
  override toDOM() {
    const group = document.createElement('span')
    for (const item of this.items) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'folio-thread-marker'
      button.ariaLabel = button.title = `Open comment: ${item.quote.slice(0, 90)}`
      button.onmousedown = (event) => event.preventDefault()
      button.onclick = () => this.open(item.id)
      group.append(button)
    }
    return group
  }
}

export function threads(props: () => EditorProps) {
  const open = (id: string) => props().onThread(id)
  function build(state: EditorState, items: Thread[]) {
    const source = state.field(buffer)
    const lines = new Map<number, Thread[]>()
    const highlights: Range<Decoration>[] = []
    for (const item of items) {
      if (item.status !== 'open' || item.from < 0 || item.to > source.text.length || item.to <= item.from)
        continue
      const from = source.cm(item.from),
        to = source.cm(item.to),
        line = state.doc.lineAt(from).from
      const group = lines.get(line)
      if (group) group.push(item)
      else lines.set(line, [item])
      highlights.push(
        Decoration.mark({ class: 'folio-thread', attributes: { 'data-folio-thread': item.id } }).range(
          from,
          to,
        ),
      )
    }
    const markers = RangeSet.of(
      [...lines].map(([line, items]) => new Discussion(items, open).range(line)),
      true,
    )
    return { markers, highlights: Decoration.set(highlights, true) }
  }
  const field = StateField.define({
    create: (state) => build(state, props().doc.threads ?? []),
    update(value, tr) {
      for (const effect of tr.effects) if (effect.is(updateThreads)) return build(tr.state, effect.value)
      if (!tr.docChanged) return value
      return { markers: value.markers.map(tr.changes), highlights: value.highlights.map(tr.changes) }
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.highlights),
  })
  return [
    field,
    passageHighlights,
    rememberWidgetEdit,
    gutter({ class: 'folio-thread-gutter', markers: (view) => view.state.field(field).markers }),
    // Replaced blocks do not have a text line in CodeMirror's gutter.
    // Collect discussions anchored anywhere in the replaced source.
    gutter({
      class: 'folio-block-gutter',
      side: 'after',
      lineMarkerChange: ({ startState, state }) => startState.field(field) !== state.field(field),
      widgetMarker(view, _, block) {
        const items: Thread[] = []
        view.state.field(field).markers.between(block.from, block.to, (pos, _end, marker) => {
          if (pos >= block.from && pos < block.to && marker instanceof Discussion) items.push(...marker.items)
        })
        return items.length ? new Discussion(items, open) : null
      },
    }),
    EditorView.domEventHandlers({
      click(event, view) {
        if (event.metaKey || event.ctrlKey || !view.state.selection.main.empty) return false
        const thread = (event.target as Element).closest<HTMLElement>('[data-folio-thread]')
        if (!thread) return false
        open(thread.dataset.folioThread!)
        return true
      },
    }),
  ]
}
