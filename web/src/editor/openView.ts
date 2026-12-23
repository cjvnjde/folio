import { isolateHistory, redo, undo } from '@codemirror/commands'
import type { Extension, Text } from '@codemirror/state'
import { EditorView, keymap, showTooltip, type TooltipView } from '@codemirror/view'
import { createElement } from 'react'
import { keyboardClosed } from '../ui/typing'
import type { Span } from './gallery'
import { openView } from './presentation'
import { render, unmount } from './reactWidget'
import { revealBlock, setView } from './reveal'
import type { EditorProps } from './types'
import type { OtherNotes } from './views'
import { changeSettings, openSettings, type ViewSettings } from './viewSettings'
import { ViewTools } from './ViewTools'
import './view.css'

// A dynamic view is YAML in a code block. In Live Preview a toolbar above the view
// changes its settings (see ViewTools.tsx), and the YAML follows (see viewSettings.ts).

const opening = /^(?:`{3,}|~{3,})[ \t]*folio-view[ \t]*$/
const closing = /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/

/** Reads the Markdown between two positions as a dynamic view, and tells where its YAML is. */
export function viewAt(doc: Text, { from, to }: Span) {
  if (from >= to) return null
  const first = doc.lineAt(from),
    last = doc.lineAt(to)
  if (first.from !== from || first.number === last.number) return null
  if (!opening.test(first.text) || !closing.test(last.text)) return null
  const start = first.to + 1,
    end = Math.max(start, last.from - 1)
  return { from: start, to: end, source: doc.sliceString(start, end) }
}

const toolsOf = (view: EditorView) => view.dom.querySelector<HTMLElement>('.folio-view-tools > *')

/** Opens the toolbar of a view. One that it can't change opens with its Markdown. */
export function editView(view: EditorView, { from, to }: Span) {
  const { doc } = view.state
  const yaml = viewAt(doc, { from, to })
  if (!yaml) return
  if (view.state.facet(openView)?.from === from) {
    toolsOf(view)?.focus({ preventScroll: true })
    return
  }
  const fixed = !openSettings(yaml.source).settings
  const anchor = fixed ? yaml.from : to
  view.dispatch({
    selection: { anchor },
    effects: [setView.of({ from, to }), ...(fixed ? [revealBlock.of(anchor), view.scrollSnapshot()] : [])],
  })
  // The toolbar takes the focus otherwise.
  if (fixed) view.focus()
}

/** Closes the toolbar and puts the caret on the line below the view. */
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

/** Shows the Markdown of the open view above it, or hides it. */
function toggleMarkdown(view: EditorView) {
  const open = view.state.facet(openView)
  const yaml = open && viewAt(view.state.doc, open)
  if (!yaml) return
  const anchor = open.markdown ? open.to : yaml.from
  view.dispatch({
    selection: { anchor },
    effects: [revealBlock.of(open.markdown ? null : anchor), view.scrollSnapshot()],
  })
  if (open.markdown) toolsOf(view)?.focus({ preventScroll: true })
  else view.focus()
}

/** Writes other settings into the YAML of the open view, as one step to undo. */
function changeView(view: EditorView, wanted: Partial<ViewSettings>) {
  const open = view.state.facet(openView)
  const yaml = open && viewAt(view.state.doc, open)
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

// Undoes a change of the note from the toolbar. The page stays where it is, unless
// that was a change somewhere else, which closes the toolbar.
function revert(view: EditorView, forward: boolean) {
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
      const yaml = open && viewAt(view.state.doc, open)
      if (!yaml) return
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
    showTooltip.compute([openView], (state) => {
      const open = state.facet(openView)
      return open && { pos: open.from, above: true, strictSide: true, create }
    }),
    keymap.of([{ key: 'Escape', run: leaveView }]),
  ]
}
