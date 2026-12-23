import { isolateHistory, redo, undo } from '@codemirror/commands'
import type { Extension, StateEffect, Text } from '@codemirror/state'
import { EditorView, keymap, showTooltip, type TooltipView } from '@codemirror/view'
import { createElement } from 'react'
import { keyboardClosed } from '../ui/typing'
import { hasEditor } from './diagramKind'
import type { Span } from './gallery'
import { openView } from './presentation'
import { render, unmount } from './reactWidget'
import { revealBlock, setView } from './reveal'
import { toolbarFor } from './toolbar'
import type { EditorProps } from './types'
import type { OtherNotes } from './views'
import { changeSettings, openSettings, type ViewSettings } from './viewSettings'
import { ViewTools } from './ViewTools'
import './view.css'

// A dynamic view is YAML in a code block. In Live Preview a toolbar above the view
// changes its settings (see ViewTools.tsx), and the YAML follows (see viewSettings.ts).

const opening = /^(?:`{3,}|~{3,})[ \t]*(\S+)(.*)$/
const closing = /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/

/**
 * Reads the Markdown between two positions as a block that opens for editing: a dynamic
 * view or a Mermaid diagram. Tells where its YAML or its code is.
 */
export function blockAt(doc: Text, { from, to }: Span) {
  if (from >= to) return null
  const first = doc.lineAt(from),
    last = doc.lineAt(to)
  if (first.from !== from || first.number === last.number) return null
  const [, name, rest] = opening.exec(first.text) ?? []
  const kind =
    name === 'folio-view' && !rest.trim() ? 'view' : name?.toLowerCase() === 'mermaid' ? 'mermaid' : null
  if (!kind || !closing.test(last.text)) return null
  const start = first.to + 1,
    end = Math.max(start, last.from - 1)
  return { kind, from: start, to: end, source: doc.sliceString(start, end) } as const
}

// What has the focus while a view or a diagram is open.
const focus = (view: EditorView) =>
  view.dom.querySelector<HTMLElement>('.folio-view-tools > *, .folio-diagram')?.focus({ preventScroll: true })

/**
 * Opens a view or a diagram for editing. A view that its toolbar can't change opens
 * with its Markdown, and only that opens for diagrams without an editor.
 */
export function editView(view: EditorView, { from, to }: Span) {
  const { doc } = view.state
  const block = blockAt(doc, { from, to })
  if (!block) return
  if (view.state.facet(openView)?.from === from) return focus(view)
  const opens = block.kind === 'view' || hasEditor(block.source)
  const fixed = !opens || (block.kind === 'view' && !openSettings(block.source).settings)
  const anchor = fixed ? block.from : to
  const effects: StateEffect<unknown>[] = opens ? [setView.of({ from, to })] : []
  if (fixed) effects.push(revealBlock.of(anchor), view.scrollSnapshot())
  view.dispatch({ selection: { anchor }, effects })
  // The toolbar takes the focus otherwise.
  if (fixed) view.focus()
}

/** Closes what is open and puts the caret on the line below it. */
export function leaveView(view: EditorView) {
  const open = view.state.facet(openView)
  if (!open) return false
  view.dispatch({
    selection: { anchor: Math.min(view.state.doc.length, open.to + 1) },
    effects: [setView.of(null), revealBlock.of(null)],
    userEvent: 'select',
  })
  if (!keyboardClosed()) view.focus()
  return true
}

/** Shows the Markdown of what is open above it, or hides it. */
export function toggleMarkdown(view: EditorView) {
  const open = view.state.facet(openView)
  const block = open && blockAt(view.state.doc, open)
  if (!block) return
  const anchor = open.markdown ? open.to : block.from
  view.dispatch({
    selection: { anchor },
    effects: [revealBlock.of(open.markdown ? null : anchor), view.scrollSnapshot()],
  })
  if (open.markdown) focus(view)
  else view.focus()
}

/** Writes other settings into the YAML of the open view, as one step to undo. */
function changeView(view: EditorView, wanted: Partial<ViewSettings>) {
  const open = view.state.facet(openView)
  const yaml = open && blockAt(view.state.doc, open)
  if (!yaml) return
  const changes = changeSettings(yaml.source, wanted).map(({ from, to, insert }) => ({
    from: yaml.from + from,
    to: yaml.from + to,
    insert,
  }))
  if (!changes.length) return
  view.dispatch({
    changes,
    // The rules for typing in the note are not for YAML.
    filter: false,
    userEvent: 'input',
    annotations: isolateHistory.of('full'),
  })
}

/**
 * Undoes a change of the note while something is open. The page stays where it is, unless
 * that was a change somewhere else, which closes what is open.
 */
export function revert(view: EditorView, forward: boolean) {
  const scroll = view.scrollSnapshot()
  const command = forward ? redo : undo
  command({
    state: view.state,
    dispatch(tr) {
      view.dispatch(tr)
      if (!view.state.facet(openView)) return view.focus()
      const stay = scroll.map(tr.changes)
      if (stay) view.dispatch({ effects: stay })
    },
  })
}

// Above the view, or at the top of the page while the rest of the view is below it.
function place(view: EditorView, tools: HTMLElement) {
  const open = view.state.facet(openView)
  const frame = view.contentDOM.querySelector('.folio-view-open .fr-frame')?.getBoundingClientRect()
  const start = open?.markdown ? view.coordsAtPos(open.from, 1) : frame
  if (!frame || !start) return new DOMRect(-1e4, -1e4, 0, 0)
  const page = view.dom.getBoundingClientRect()
  const bars = view.state.facet(EditorView.scrollMargins).map((margins) => margins(view)?.top ?? 0)
  const highest = page.top + Math.max(0, ...bars) + tools.offsetHeight
  const left = Math.max(page.left + 8, Math.min(frame.left, page.right - tools.offsetWidth - 8))
  const top = Math.max(start.top - GAP, highest)
  // CodeMirror hides a toolbar whose view is outside of the page.
  return { left, right: Math.max(left, frame.right), top, bottom: Math.max(top, frame.bottom) }
}

/** Shows the toolbar of the open diagram, which the part that edits it brings along. */
const { show: showDiagramTools, field: diagramTools } = toolbarFor(openView)
export { showDiagramTools }

// How far the toolbar is from the view.
const GAP = 12

export function viewTools(props: () => EditorProps, others: OtherNotes): Extension {
  function create(view: EditorView): TooltipView {
    const dom = document.createElement('div')
    dom.className = 'folio-view-tools'
    const actions = {
      change: (wanted: Partial<ViewSettings>) => {
        try {
          changeView(view, wanted)
        } catch (error) {
          props().onError((error as Error).message)
        }
      },
      toggleMarkdown: () => toggleMarkdown(view),
      leave: () => void leaveView(view),
      revert: (forward: boolean) => revert(view, forward),
    }
    function draw() {
      const open = view.state.facet(openView)
      const yaml = open && blockAt(view.state.doc, open)
      if (!open || yaml?.kind !== 'view') return
      const { source } = yaml
      const { markdown } = open
      render(dom, createElement(ViewTools, { source, markdown, props: props(), others, actions }))
    }
    draw()
    return {
      dom,
      // CodeMirror wouldn't make it wide again after the window was narrow.
      resize: false,
      getCoords: () => place(view, dom),
      update: ({ transactions }) => {
        if (transactions.length) draw()
      },
      destroy: () => unmount(dom),
    }
  }
  return [
    diagramTools,
    showTooltip.compute([openView], (state) => {
      const open = state.facet(openView)
      return open?.kind === 'view' ? { pos: open.from, above: true, strictSide: true, create } : null
    }),
    keymap.of([{ key: 'Escape', run: leaveView }]),
  ]
}
