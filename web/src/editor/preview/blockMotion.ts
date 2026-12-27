import { syntaxTree } from '@codemirror/language'
import { EditorSelection, type EditorState } from '@codemirror/state'
import type { EditorView, KeyBinding } from '@codemirror/view'
import { betweenBlocks, fenceAt } from '../typing/edges'
import { collapsed, setOpen, shownSections } from '../folding/folds'
import { galleryAt, stepPicture } from '../media/gallery'
import type { Drawn } from './previewRanges'
import { revealBlock } from '../text/reveal'
import { Rendered } from './widgets'

// The arrow keys around blocks that are drawn in place of their Markdown. The
// caret would otherwise jump over them, or stop where nobody can see it.

type Preview = Pick<Drawn, 'ranges' | 'hidden'> & { ime: boolean }

const isMedia = (widget: unknown): widget is Rendered =>
  widget instanceof Rendered && widget.block && /^(?:embed|gallery|html)$/.test(widget.kind)

function moveCaret(view: EditorView, selection: ReturnType<EditorView['moveVertically']>) {
  view.dispatch({ selection, userEvent: 'select', scrollIntoView: true })
  return true
}

export function blockMotion(preview: (state: EditorState) => Preview): KeyBinding[] {
  // Goes to the picture beside this one in its gallery.
  function step(view: EditorView, forward: boolean) {
    const { hidden, ime } = preview(view.state)
    const selection = hidden && !ime ? stepPicture(view.state, forward) : null
    if (!selection) return false
    // Like a click on the picture. Selected text would bring up the text tools.
    view.dispatch({ selection, userEvent: selection.main.empty ? 'select' : 'media', scrollIntoView: true })
    return true
  }

  // Formatted pictures are one row: the caret stops at their near edge, where
  // it is drawn, and the next press leaves them. Returns nothing when the caret
  // isn't on a picture.
  function leavePicture(view: EditorView, down: boolean) {
    const { selection, doc } = view.state
    const { main } = selection
    const line = doc.lineAt(main.head)
    // From a selected picture of a gallery, leave the whole gallery.
    const head = main.empty ? main.head : down ? line.to : line.from
    let leave: number | undefined
    preview(view.state).ranges.between(line.from, line.to, (from, to, { spec }) => {
      if (isMedia(spec.widget) && from === line.from && to === line.to && (head === from || head === to))
        leave = down ? to : from
    })
    if (leave === undefined) return
    const target = view.moveVertically(EditorSelection.cursor(leave), down)
    return target.head === leave ? false : moveCaret(view, target)
  }

  // Let CodeMirror handle wrapped lines until the last visual row.
  function onLastRow(view: EditorView, down: boolean) {
    const { main } = view.state.selection
    const line = view.state.doc.lineAt(main.head)
    return view.moveToLineBoundary(main, down, true).head === (down ? line.to : line.from)
  }

  // Long code opens before the caret goes on to the lines of it that are hidden.
  function openCode(view: EditorView, down: boolean) {
    const { state } = view,
      { doc } = state
    let line = doc.lineAt(state.selection.main.head)
    // Fences without a place for the caret can be between it and the end of the code.
    if (!down)
      do {
        if (line.number === 1) return
        line = doc.line(line.number - 1)
      } while (fenceAt(state, line.from))
    const code = shownSections(state).find(
      ({ section: s, open }) => !open && s.code && line.to === (down ? s.head : s.to),
    )
    if (!code || !onLastRow(view, down)) return
    const effects = setOpen.of({ line: code.section.line, open: true })
    view.dispatch({ effects, userEvent: 'select', scrollIntoView: true })
  }

  // Leaves code for the place between it and a block that touches it.
  function stopBetween(view: EditorView, down: boolean) {
    const stop = betweenBlocks(view.state, down)
    if (stop === null || !onLastRow(view, down)) return false
    const { goalColumn } = view.moveVertically(view.state.selection.main, down)
    return moveCaret(view, EditorSelection.cursor(stop, 0, undefined, goalColumn))
  }

  // Passes over hidden code fences and keeps the column.
  function passFences(view: EditorView, down: boolean) {
    const { state } = view
    let target = view.moveVertically(state.selection.main, down)
    if (!fenceAt(state, target.head)) return false
    for (let i = 0; i < 4 && fenceAt(state, target.head); i++) target = view.moveVertically(target, down)
    // At the end of the note there may be nothing to move on to. The
    // blockEdges filter then finds the nearest place for the caret.
    return moveCaret(view, target)
  }

  // Goes to the near edge of the block on the next line, or into its Markdown.
  function enter(view: EditorView, down: boolean) {
    const { selection, doc } = view.state
    const { ranges, hidden } = preview(view.state)
    const line = doc.lineAt(selection.main.head)
    const boundary = down ? line.to : line.from
    let next = boundary + (down ? 1 : -1)
    // The row below collapsed text is the next one.
    if (down) for (const { from, to } of collapsed(view.state)) if (from === next) next = to + 1
    if (next < 0 || next > doc.length) return false
    let anchor: number | undefined,
      reveal = false
    ranges.between(next, next, (from, to, { spec: { widget } }) => {
      if (!(widget instanceof Rendered) || !widget.block || from >= to || (down ? from : to) !== next) return
      if (hidden && isMedia(widget)) anchor = down ? from : to
      else if (!hidden || widget.kind === 'mermaid') {
        anchor = widget.sourceEdge(doc, from + widget.lead, down)
        reveal = !!hidden
      }
    })
    if (anchor === undefined || !onLastRow(view, down)) return false
    view.dispatch({
      selection: { anchor },
      effects: reveal ? revealBlock.of(anchor) : undefined,
      userEvent: 'select',
      scrollIntoView: true,
    })
    return true
  }

  function vertical(view: EditorView, down: boolean) {
    const { selection, doc } = view.state
    const { ime, hidden } = preview(view.state)
    const { main } = selection
    if (ime || selection.ranges.length !== 1) return false
    if (main.empty) openCode(view, down)
    if (!hidden) return main.empty && enter(view, down)
    const picture =
      !main.empty &&
      galleryAt(syntaxTree(view.state), doc, main.from)?.some(
        (one) => one.from === main.from && one.to === main.to,
      )
    if (!main.empty && !picture) return false
    return (
      leavePicture(view, down) ?? (stopBetween(view, down) || enter(view, down) || passFences(view, down))
    )
  }

  // CodeMirror then selects one more line.
  function select(view: EditorView, down: boolean) {
    if (!preview(view.state).ime) openCode(view, down)
    return false
  }

  return [
    { key: 'ArrowDown', run: (view) => vertical(view, true), shift: (view) => select(view, true) },
    { key: 'ArrowUp', run: (view) => vertical(view, false), shift: (view) => select(view, false) },
    { key: 'ArrowRight', run: (view) => step(view, true) },
    { key: 'ArrowLeft', run: (view) => step(view, false) },
  ]
}
