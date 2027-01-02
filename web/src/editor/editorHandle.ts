import { isolateHistory } from '@codemirror/commands'
import { openSearchPanel } from '@codemirror/search'
import { EditorView } from '@codemirror/view'
import { anchorOffset } from '../markdown/headings'
import { bodyStart, headerLimit } from '../markdown/properties'
import { dragLink } from '../vault/links'
import { keepsBlanks } from '../vault/noteFolders'
import { applyLayout, resized } from './render/applyLayout'
import { resizeBlock } from './render/layout'
import { fillTitle, focusBlank } from './insert/blanks'
import { buffer, exact, selection } from './text/buffer'
import { newFirstLine } from './firstLine'
import { foldMotion, FOLD_MOTION } from './folding/foldMotion'
import {
  activeColors,
  activeFormats,
  armLinkActions,
  currentAlignment,
  currentBlock,
  formatColor,
  formatSelection,
  highlightColorFormat,
  isAlignFormat,
  isBlockType,
  textColorFormat,
} from './typing/format'
import type { Patch } from '../markdown/passages'
import type { MountedEditor } from './mount'
import { coverOf } from './parts/fullView'
import { findWords } from './parts/FindPanel'
import { pictureIn } from './media/pictureIn'
import { passageRect } from './passageRect'
import { drafting } from './properties/PropertyTable'
import { fullKind, openFile } from './full/openFile'
import { readingOffset, showPlace, watchReading } from './readingPosition'
import { cellFields, selectedCells } from './tables/tableSelection'
import { markPassages } from './marks/threads'
import type { BlockKind, EditorHandle, EditorProps, LayoutEdit } from './types'
import { addEmbed, placeIn } from '../voice/placing'

// What the rest of the app can ask of an open editor. types.ts describes it.
export function editorHandle(
  { view, restored, snapshots }: MountedEditor,
  props: () => EditorProps,
  insertBlock: (view: EditorView, kind: BlockKind) => void,
): EditorHandle {
  function change(base: string, patches: Patch[], userEvent: string, sizes: LayoutEdit[] = []) {
    const change = snapshots.prepare(base, patches, view.state.field(buffer))
    if (!change) return
    const edit = {
      changes: change.edits,
      effects: exact.of(change.source),
      annotations: isolateHistory.of('full'),
      userEvent,
    }
    const blocks = sizes.length ? resized(view, props(), sizes, view.state.update(edit)) : []
    if (!blocks) throw new Error('The new size does not fit this block.')
    view.dispatch({ ...edit, effects: [edit.effects, ...blocks.map((block) => resizeBlock.of(block))] })
    return change
  }
  // The caret of the text can be anywhere while a cell, a property or the title is written.
  const inText = () => {
    const field = document.activeElement
    return field === view.contentDOM || !view.dom.closest('.folio-editor')?.contains(field)
  }
  return {
    focus: () => (coverOf(view) ?? view).focus(),
    openFirstLine() {
      view.dispatch(newFirstLine(view.state))
      view.focus()
    },
    fillTitle: (title) => fillTitle(view, title, props()),
    focusBlank: () => !keepsBlanks(props().doc.path) && focusBlank(view, props().source),
    addProperties() {
      if (bodyStart(view.state.doc.sliceString(0, headerLimit + 16))) return
      view.dispatch({ effects: [drafting.of(true), EditorView.scrollIntoView(0)] })
    },
    find(query) {
      openSearchPanel(view)
      if (query !== undefined) findWords(view, query)
    },
    inText,
    blockType: () => (inText() ? currentBlock(view.state) : null),
    alignment: () => (inText() ? currentAlignment(view.state) : null),
    formats() {
      const cell = document.activeElement && cellFields.get(document.activeElement)
      if (cell) return activeFormats(cell.state)
      const cells = selectedCells(view)
      if (!cells) return activeFormats(view.state)
      return cells.single ? activeFormats(view.state.update({ selection: cells.selection }).state) : []
    },
    colors() {
      const cell = document.activeElement && cellFields.get(document.activeElement)
      if (cell) return activeColors(cell.state)
      const cells = selectedCells(view)
      if (!cells) return activeColors(view.state)
      return cells.single
        ? activeColors(view.state.update({ selection: cells.selection }).state)
        : { text: '', highlight: '' }
    },
    setTextColor(id) {
      const cell = document.activeElement && cellFields.get(document.activeElement)
      if (cell) {
        cell.dispatch(formatColor(textColorFormat(cell.state, id)))
        cell.focus()
        return
      }
      const cells = selectedCells(view)
      if (cells) {
        if (!cells.single) return
        const state = view.state.update({ selection: cells.selection }).state
        const spec = formatColor(textColorFormat(state, id))
        const ownEffects = spec.effects ? (Array.isArray(spec.effects) ? spec.effects : [spec.effects]) : []
        view.dispatch({
          ...spec,
          scrollIntoView: false,
          effects: [...ownEffects, view.scrollSnapshot()],
        })
      } else view.dispatch(formatColor(textColorFormat(view.state, id)))
      view.focus()
    },
    setHighlightColor(id) {
      const cell = document.activeElement && cellFields.get(document.activeElement)
      if (cell) {
        cell.dispatch(formatColor(highlightColorFormat(cell.state, id)))
        cell.focus()
        return
      }
      const cells = selectedCells(view)
      if (cells) {
        if (!cells.single) return
        const state = view.state.update({ selection: cells.selection }).state
        const spec = formatColor(highlightColorFormat(state, id))
        const ownEffects = spec.effects ? (Array.isArray(spec.effects) ? spec.effects : [spec.effects]) : []
        view.dispatch({
          ...spec,
          scrollIntoView: false,
          effects: [...ownEffects, view.scrollSnapshot()],
        })
      } else view.dispatch(formatColor(highlightColorFormat(view.state, id)))
      view.focus()
    },
    format(kind) {
      const block = isBlockType(kind) || isAlignFormat(kind)
      const cell = document.activeElement && cellFields.get(document.activeElement)
      if (cell) {
        if (block) return
        cell.dispatch(formatSelection(cell.state, kind))
        cell.focus()
        return
      }
      if (block && !inText()) return
      const cells = selectedCells(view)
      if (cells) {
        if (!cells.single || isAlignFormat(kind)) return
        const state = view.state.update({ selection: cells.selection }).state
        const spec = formatSelection(state, kind)
        const ownEffects = spec.effects ? (Array.isArray(spec.effects) ? spec.effects : [spec.effects]) : []
        view.dispatch({
          ...spec,
          scrollIntoView: false,
          effects: [...ownEffects, view.scrollSnapshot()],
        })
      } else view.dispatch(formatSelection(view.state, kind))
      view.focus()
    },
    getText: () => snapshots.capture(view.state.field(buffer)),
    // Nobody sees what is selected below a file.
    getSelection: () => (coverOf(view) ? null : (selectedCells(view)?.range ?? selection(view.state))),
    applyLayout: (edits) => applyLayout(view, props(), edits),
    apply(base, patches, sizes, mapped) {
      const changed = change(base, patches, mapped ? 'input.ai.thread' : 'input.ai', sizes)
      if (changed) mapped?.(changed.mapped)
      return !!changed
    },
    revise: (base, patches) => !!change(base, patches, 'input.dialog'),
    highlightPassages(ranges) {
      if (view.dom.isConnected) view.dispatch({ effects: markPassages.of(ranges) })
    },
    watchLayout(update) {
      const layout = () => {
        if (!view.plugin(foldMotion)?.moving) update()
      }
      const fold = (event: Event) => update((event as CustomEvent).detail ?? undefined)
      const observer = new ResizeObserver(layout)
      observer.observe(view.contentDOM)
      view.scrollDOM.addEventListener('scroll', layout, { passive: true })
      view.scrollDOM.addEventListener(FOLD_MOTION, fold)
      return () => {
        observer.disconnect()
        view.scrollDOM.removeEventListener('scroll', layout)
        view.scrollDOM.removeEventListener(FOLD_MOTION, fold)
      }
    },
    readingOffset: () => readingOffset(view),
    watchReading: (update) => watchReading(view, update),
    coordsAt: (offset) => passageRect(view, offset),
    dropNote(entry, x, y) {
      const { left, right, top, bottom } = view.scrollDOM.getBoundingClientRect()
      if (entry.deleted || entry.kind === 'folder') return
      if (x < left || x >= right || y < top || y >= bottom) return
      const from = view.posAtCoords({ x, y }, false)
      const { doc, entries } = props()
      const insert = dragLink(entry, doc.path, entries)
      view.dispatch({
        changes: { from, insert },
        selection: { anchor: from + insert.length },
        userEvent: 'input.drop',
        scrollIntoView: true,
      })
      view.focus()
    },
    openFile(id, place) {
      const entry = props().entries.find((entry) => entry.id === id && !entry.deleted)
      if (!entry || !fullKind(entry)) return false
      void openFile(view, entry, place)
      return true
    },
    showFile(id) {
      const place = pictureIn(view.state, id, props())
      if (!place) return false
      const source = view.state.field(buffer)
      this.jump(source.raw(place.from), source.raw(place.to))
      return true
    },
    restorePlace(place) {
      if (!restored) showPlace(view, place)
    },
    showPlace: (place) => showPlace(view, place),
    jump(target, to) {
      void coverOf(view)?.leave()
      const source = view.state.field(buffer)
      const from = typeof target === 'number' ? target : anchorOffset(source.text, target)
      if (from === null) {
        props().onError('Heading or block not found')
        return
      }
      const position = (offset: number) => source.cm(Math.max(0, Math.min(offset, source.text.length)))
      const anchor = position(from)
      view.dispatch({
        selection: { anchor, head: position(to ?? from) },
        effects: [EditorView.scrollIntoView(anchor, { y: 'center' }), armLinkActions.of(false)],
      })
      view.focus()
    },
    insert(text) {
      view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input', scrollIntoView: true })
      view.focus()
    },
    addEmbed(link) {
      const { text } = view.state.field(buffer)
      const patch = addEmbed(text, placeIn(text, readingOffset(view)), link)
      if (!change(text, [patch], 'input.dialog')) return false
      const end = view.state.field(buffer).cm(patch.from + patch.replacement.trimEnd().length)
      view.dispatch({ effects: EditorView.scrollIntoView(end, { y: 'center' }) })
      return true
    },
    insertBlock(kind) {
      if (inText()) insertBlock(view, kind)
    },
  }
}
