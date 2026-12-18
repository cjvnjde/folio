import { RangeSet, StateEffect, StateField, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, gutter, GutterMarker } from '@codemirror/view'
import type { EditorProps, Thread } from '../types'
import { buffer } from './buffer'

export const updateThreads = StateEffect.define<Thread[]>()

class Discussion extends GutterMarker {
  constructor(
    readonly items: Thread[],
    readonly open: EditorProps['onThread'],
  ) {
    super()
  }
  eq(other: Discussion) {
    return (
      other.items.length === this.items.length && this.items.every((item, i) => item === other.items[i])
    )
  }
  toDOM() {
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
      if (
        item.status !== 'open' ||
        item.from < 0 ||
        item.to > source.text.length ||
        item.to <= item.from
      )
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
    gutter({ class: 'folio-thread-gutter', markers: (view) => view.state.field(field).markers }),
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
