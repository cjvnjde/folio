import { isolateHistory, redo, undo } from '@codemirror/commands'
import { Transaction, type Extension, type StateEffect, type Text } from '@codemirror/state'
import { EditorView, keymap, repositionTooltips, showTooltip, type TooltipView } from '@codemirror/view'
import { createElement } from 'react'
import { leaveText } from '../../ui/takeFocus'
import { keyboardClosed } from '../../ui/typing'
import { settle } from './blockElement'
import { hasEditor } from '../diagrams/diagramKind'
import { changeChart, openChart, type ChartSettings } from '../charts/chartSettings'
import { ChartTools } from '../charts/ChartTools'
import type { FollowTable } from '../charts/drawChart'
import { liveData } from '../charts/liveData'
import { blockNames, openView } from '../text/presentation'
import { render, unmount } from '../parts/reactWidget'
import { revealBlock, setView } from '../text/reveal'
import { placeBelow, toolbarFor } from '../parts/toolbar'
import type { EditorProps } from '../types'
import type { OtherNotes } from '../views/views'
import { changeSettings, openSettings, type ViewSettings } from '../views/viewSettings'
import { ViewTools } from '../views/ViewTools'
import type { Change, Span } from '../text/textChanges'
import '../views/view.css'

// A dynamic view is YAML in a code block, and so is a chart. In Live Preview a toolbar below
// it changes its settings (see ViewTools.tsx and ChartTools.tsx), and the YAML follows (see
// viewSettings.ts and chartSettings.ts).

const opening = /^(?:`{3,}|~{3,})[ \t]*(\S+)(.*)$/
const closing = /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/

/** Whether there is a picture between two positions, which opens as well. */
export const pictureAt = (doc: Text, { from, to }: Span) =>
  from < to && /^(?:!\[[^]*[\])]|<img\b[^]*>)$/i.test(doc.sliceString(from, to))

/**
 * Reads the Markdown between two positions as a block that opens for editing: a dynamic
 * view, a chart or a Mermaid diagram. Tells where its YAML or its code is.
 */
export function blockAt(doc: Text, { from, to }: Span) {
  if (from >= to) return null
  const first = doc.lineAt(from),
    last = doc.lineAt(to)
  if (first.from !== from || first.number === last.number) return null
  const [, name, rest] = opening.exec(first.text) ?? []
  const kind =
    (!rest?.trim() && blockNames.get(name)) || (name?.toLowerCase() === 'mermaid' ? 'mermaid' : null)
  if (!kind || !closing.test(last.text)) return null
  const start = first.to + 1,
    end = Math.max(start, last.from - 1)
  return { kind, from: start, to: end, source: doc.sliceString(start, end) } as const
}

// Whether the toolbar can change the settings. Otherwise only the YAML can.
const canChange = (kind: 'view' | 'chart', source: string) =>
  !!(kind === 'view' ? openSettings(source) : openChart(source)).settings

// What has the focus while a view, a diagram or a picture is open.
const focus = (view: EditorView) =>
  leaveText(view.dom.querySelector('.folio-view-tools > *, .folio-diagram, .picture-editor'))

/** Gives the focus to the note after something in it was dragged, so that undo works at once. */
export function takeKeys(view: EditorView) {
  if (view.state.facet(openView)) focus(view)
  else settle(view)
}

/**
 * Opens a view, a chart or a diagram for editing. One that its toolbar can't change opens
 * with its Markdown, and only that opens for diagrams without an editor.
 */
export function editView(view: EditorView, { from, to }: Span) {
  const { doc } = view.state
  const block = blockAt(doc, { from, to })
  if (!block) return
  if (view.state.facet(openView)?.from === from) return focus(view)
  const { kind, source } = block
  const opens = kind !== 'mermaid' || hasEditor(source)
  const fixed = !opens || (kind !== 'mermaid' && !canChange(kind, source))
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

/** Changes the YAML of a block, as one step to undo unless nobody chose that. */
function changeYaml(view: EditorView, span: Span | null, change: (yaml: string) => Change[], chosen = true) {
  const yaml = span && blockAt(view.state.doc, span)
  if (!yaml) return
  const changes = change(yaml.source).map(({ from, to, insert }) => ({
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
    annotations: chosen ? isolateHistory.of('full') : Transaction.addToHistory.of(false),
  })
}

/** Writes down what a view shows, so that it stays that way. See `KeepSettings`. */
export function keepSettings(view: EditorView, span: Span, wanted: Partial<ViewSettings>, chosen = false) {
  try {
    changeYaml(view, span, (yaml) => changeSettings(yaml, wanted), chosen)
  } catch (error) {
    // This YAML can only be changed by hand. The view works without what nobody asked for.
    if (chosen) throw error
  }
  if (chosen) takeKeys(view)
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

/** Shows the toolbar of an open diagram or picture, which the part that edits it brings along. */
const { show: showEditorTools, field: editorTools } = toolbarFor(openView)
export { showEditorTools }

export function viewTools(props: () => EditorProps, others: OtherNotes): Extension {
  function create(view: EditorView): TooltipView {
    const dom = document.createElement('div')
    dom.className = 'folio-edit-tools folio-view-tools'
    // A view gets another height with other settings. The toolbar stays where it is while it
    // is being used for that, and follows after that.
    let stays = false,
      height = 0,
      left = 0
    const isUsed = () => dom.matches(':hover') || !!dom.querySelector('[data-popup-open]')
    // A menu gives the focus back when it closes.
    for (const type of ['pointerleave', 'focusin']) dom.addEventListener(type, () => repositionTooltips(view))
    // The view and what is above it get their height after CodeMirror has placed the toolbar.
    const observer = new ResizeObserver(() => repositionTooltips(view))
    observer.observe(view.contentDOM)
    function change(changes: (yaml: string) => Change[]) {
      stays = true
      try {
        changeYaml(view, view.state.facet(openView), changes)
      } catch (error) {
        props().onError((error as Error).message)
      }
    }
    const changeView = (wanted: Partial<ViewSettings>) => change((yaml) => changeSettings(yaml, wanted))
    const changeOpenChart = (wanted: Partial<ChartSettings>) => change((yaml) => changeChart(yaml, wanted))
    // The columns that a chart has to choose from.
    const follow: FollowTable = (table, changed, signal) =>
      view
        .plugin(liveData)
        ?.follow(() => ({ from: view.state.facet(openView)?.from ?? 0, table: table() }), changed, signal)
    const actions = {
      toggleMarkdown: () => {
        stays = false
        toggleMarkdown(view)
      },
      leave: () => void leaveView(view),
      revert: (forward: boolean) => revert(view, forward),
    }
    function draw() {
      const open = view.state.facet(openView)
      const yaml = open && blockAt(view.state.doc, open)
      if (!open || !yaml || yaml.kind === 'mermaid') return
      const { source } = yaml
      const { markdown } = open
      render(
        dom,
        yaml.kind === 'chart'
          ? createElement(ChartTools, {
              source,
              markdown,
              follow,
              actions: { ...actions, change: changeOpenChart },
            })
          : createElement(ViewTools, {
              source,
              markdown,
              props: props(),
              others,
              actions: { ...actions, change: changeView },
            }),
      )
    }
    draw()
    return {
      dom,
      // CodeMirror wouldn't make it wide again after the window was narrow.
      resize: false,
      offset: { x: 0, y: 7 },
      getCoords: () => {
        // It keeps its height while the view in it is drawn anew.
        const host = view.contentDOM.querySelector('.folio-view-open')?.getBoundingClientRect()
        if (!host) return new DOMRect(-1e4, -1e4, 0, 0)
        stays &&= isUsed()
        if (!stays) ({ height } = host)
        const place = placeBelow(view, dom, new DOMRect(host.x, host.y, host.width, height))
        if (!stays) ({ left } = place)
        return { ...place, left }
      },
      update: ({ transactions }) => {
        if (transactions.length) draw()
      },
      destroy: () => {
        observer.disconnect()
        unmount(dom)
      },
    }
  }
  return [
    editorTools,
    showTooltip.compute([openView], (state) => {
      const open = state.facet(openView)
      return open && (open.kind === 'view' || open.kind === 'chart')
        ? { pos: open.from, above: false, strictSide: true, create }
        : null
    }),
    keymap.of([{ key: 'Escape', run: leaveView }]),
  ]
}
