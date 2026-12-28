import { acceptCompletion } from '@codemirror/autocomplete'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  insertNewlineAndIndent,
} from '@codemirror/commands'
import { deleteMarkupBackward } from '@codemirror/lang-markdown'
import { indentUnit, syntaxHighlighting } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import { EditorState, Prec, Transaction, type StateCommand, type TransactionSpec } from '@codemirror/state'
import { drawSelection, dropCursor, EditorView, keymap } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { markdownSupport } from '../markdown/grammar'
import { blankClicks, blankKeys, emptyPageSlot, filling } from './insert/blanks'
import { buffer, BufferText, changesBetween, exact, Snapshots } from './text/buffer'
import { clearance } from './clearance'
import { enterAfter } from './typing/afterBlock'
import { clipboard } from './typing/clipboard'
import { wikiPicker } from './marks/completions'
import { enterPastMark } from './marks/dictatedMark'
import { displayChanges, displayMode } from './displayMode'
import { composition, followContext } from './typing/composition'
import { chooseLanguage, keepSymbols, typedSymbols, withFormatting } from './typing/conversion'
import { editingRules } from './typing/editingRules'
import { selectText } from './typing/headerEdges'
import { refreshLinks } from './render/markup'
import { continueMarkdown } from './typing/enter'
import { leaveEquation } from './equations/equation'
import { baseKeys, findCommands, lineCommands } from './parts/commandKeys'
import { findPanel } from './parts/FindPanel'
import { coverOf } from './parts/fullView'
import { caretAtOpen } from './firstLine'
import { footnoteBox } from './marks/footnoteBox'
import { readFootnote } from './marks/footnotes'
import { lineHints } from './preview/hints'
import { edgeTyping } from './typing/input'
import { indentItems, keepText, outdentItems } from './typing/listIndent'
import { deleteAbove, enterAbove } from './typing/listMark'
import { nextWords, nextWordsKeys } from './typing/nextWords'
import { breakCode, indentCode, joinCode, outdentCode } from './typing/quotedCode'
import { liveData } from './charts/liveData'
import { newLines } from './preview/newLine'
import { noteHover } from './marks/noteHover'
import { imageSlot } from './media/pictureSlot'
import { preview } from './preview/preview'
import { propertyDraft } from './properties/PropertyTable'
import { placeOf, readingPosition } from './readingPosition'
import type { RecentEditors } from './recent'
import { recorderSlot } from './marks/RecorderSlot'
import { fileRoom } from './selection/mediaDrag'
import { selectionOrder } from './selection/selectionOrder'
import { selectionReport } from './selection/selectionReport'
import { slashCommands, type TemplateCommands } from './insert/slash'
import { sourcePreview } from './preview/sourcePreview'
import { parsedTo } from './text/syntax'
import { cellMarkers, highlightCells } from './tables/tableSelection'
import { tagSuggestions } from './marks/tagInput'
import { passageHighlights, threads, updateThreads, widgetThreads } from './marks/threads'
import type { BlockKind, EditorProps } from './types'
import { noteParts } from './marks/noteParts'
import { loadedVim } from './typing/vim'

export interface MountedEditor {
  view: EditorView
  // Whether it is as it was when the note was last closed.
  restored: boolean
  snapshots: Snapshots
  attach(files: File[], point?: { x: number; y: number }): void
  /** Files that are held over the note, see `fileDrop`. */
  files: { over(event: DragEvent): boolean; leave(): void; receive(files: File[], event: DragEvent): void }
  destroy(): void
}

interface Mount {
  host: HTMLElement
  // As high as the chat bar that floats over the end of the note.
  spacer: HTMLElement
  // Shown on an empty page.
  offer: HTMLElement
  props: () => EditorProps
  recent: RecentEditors
  insert: (view: EditorView, kind: BlockKind) => void
  templates: TemplateCommands
}

const deleteMarkup: StateCommand = (target) =>
  deleteMarkupBackward(parsedTo(target, target.state.selection.main.head))

// These come before the keys of any other extension.
const firstKeys = (props: () => EditorProps) =>
  Prec.highest(
    keymap.of([
      { key: 'Enter', run: acceptCompletion },
      { key: 'Enter', run: chooseLanguage },
      { key: 'Enter', run: leaveEquation },
      {
        key: 'Enter',
        run: enterPastMark(continueMarkdown, insertNewlineAndIndent),
        shift: enterPastMark(insertNewlineAndIndent),
      },
      { key: 'Enter', run: enterAfter, shift: enterAfter },
      { key: 'Enter', run: enterAbove },
      { key: 'Enter', run: breakCode },
      { key: 'Enter', run: continueMarkdown },
      { key: 'Backspace', run: keepSymbols },
      { key: 'Backspace', run: deleteAbove },
      { key: 'Backspace', run: joinCode },
      { key: 'Backspace', run: deleteMarkup },
      { key: 'Tab', run: acceptCompletion },
      ...nextWordsKeys,
      blankKeys(() => props().source),
      { key: 'Tab', run: indentItems, shift: outdentItems },
      { key: 'Tab', run: indentCode, shift: outdentCode },
      { key: 'Tab', run: keepText },
    ]),
  )

// Passages of a table are marked in its cells, which are not part of the text.
const cellHighlights = EditorView.updateListener.of(({ view, startState, state }) => {
  if (startState.field(passageHighlights) !== state.field(passageHighlights)) highlightCells(view)
})

// A file over the note marks what the note quotes from it.
const coverUpdates = EditorView.updateListener.of(({ docChanged, view }) => {
  if (docChanged) coverOf(view)?.changed()
})

// Hands every edit to the app, which saves it.
const changeReport = (props: () => EditorProps, snapshots: Snapshots) =>
  EditorView.updateListener.of(({ docChanged, transactions, changes, state }) => {
    if (!docChanged) return
    const remote = transactions.some((tr) => tr.annotation(Transaction.remote))
    snapshots.update(changes, remote)
    if (remote) return
    const { doc, onChange, saveThread, onError } = props()
    const changed = transactions.filter((tr) => tr.docChanged)
    const anchors = changed.length === 1 ? widgetThreads(changed[0], doc) : []
    const assisted = changed.some((tr) => tr.isUserEvent('input.ai'))
    onChange(state.field(buffer).text, assisted)
    for (const thread of anchors) void saveThread(thread).catch((error) => onError(error.message))
  })

export function mountEditor({ host, spacer, offer, props, recent, insert, templates }: Mount): MountedEditor {
  const initial = props()
  const { id, text } = initial.doc
  const cached = recent.take(id, text)
  const snapshots = new Snapshots()
  const { extension: pasting, upload } = clipboard(props)
  const { extension: clear, bottom } = clearance(spacer)
  const vim = initial.vimMode ? loadedVim() : undefined
  const extensions = [
    cached ? buffer : buffer.init(() => new BufferText(text)),
    history(),
    // Native selection follows actual glyphs across line padding, block
    // replacements and table cells. Vim needs the synthetic block cursor.
    vim ? [Prec.highest(vim.vim({ status: true })), drawSelection()] : [],
    dropCursor(),
    EditorView.lineWrapping,
    indentUnit.of('  '),
    EditorView.contentAttributes.of({
      'aria-label': 'Markdown editor',
      autocapitalize: 'sentences',
    }),
    displayMode(initial),
    emptyPageSlot(offer),
    threads(props),
    noteParts(props),
    clear,
    firstKeys(props),
    pasting,
    filling,
    blankClicks,
    edgeTyping,
    lineHints,
    newLines,
    typedSymbols,
    editingRules,
    liveData,
    preview(props, cached?.viewport),
    sourcePreview(props),
    wikiPicker(props, [
      tagSuggestions(props),
      slashCommands(insert, (action) => action !== 'generate' || !!props().imageModel, templates),
    ]),
    markdownSupport,
    syntaxHighlighting(classHighlighter),
    imageSlot,
    recorderSlot,
    propertyDraft,
    readingPosition,
    search({ top: true, literal: true, createPanel: findPanel('Find in note') }),
    findCommands,
    lineCommands,
    nextWords(props),
    baseKeys([indentWithTab, { key: 'Mod-a', run: selectText }], searchKeymap, defaultKeymap, historyKeymap),
    EditorView.domEventObservers({
      scroll: (_, view) => props().onScroll(placeOf(view)),
    }),
    composition,
    cellHighlights,
    cellMarkers.of(highlightCells),
    changeReport(props, snapshots),
    coverUpdates,
    selectionReport(props, spacer, bottom),
    selectionOrder,
  ]
  const view = new EditorView({
    parent: host,
    state: cached
      ? cached.restore(extensions)
      : EditorState.create({ doc: text, selection: { anchor: caretAtOpen(text) }, extensions }),
    scrollTo: cached?.scroll,
    dispatchTransactions: (transactions, view) => view.update(withFormatting(transactions)),
  })
  followContext(view)
  const events = new AbortController()
  noteHover(view.contentDOM, props, events.signal, (label) =>
    // The box shows the text already.
    view.state.field(footnoteBox) ? '' : readFootnote(view.state, label),
  )
  const cm = vim?.getCM(view)
  if (cm) cm.save = () => props().onSave()
  const room = fileRoom(view, upload)
  const attach: MountedEditor['attach'] = (files, point) => {
    if (point) view.dispatch({ selection: { anchor: view.posAtCoords(point, false) } })
    view.focus()
    void upload(view, files, view.state.selection.main)
  }
  return {
    view,
    restored: !!cached,
    snapshots,
    attach,
    files: {
      over: room.over,
      leave: room.leave,
      receive(files, event) {
        if (!room.drop(files, event)) attach(files, { x: event.clientX, y: event.clientY })
      },
    },
    destroy() {
      events.abort()
      CSS.highlights?.delete('folio-passages')
      recent.remember(id, { state: view.state, viewport: view.viewport, scroll: view.scrollSnapshot() })
      view.destroy()
    },
  }
}

// Brings an open editor in line with what the app now has: other settings, a new
// list of files, or a change of the text that came from elsewhere.
export function updateEditor(view: EditorView, before: EditorProps, now: EditorProps) {
  const { text, threads } = now.doc
  const source = view.state.field(buffer)
  const effects = displayChanges(view, before, now)
  const edit: TransactionSpec = {}
  const external = text !== before.doc.text && text !== source.text
  if (external) {
    edit.changes = changesBetween(source.text, text)
    edit.annotations = [Transaction.remote.of(true), Transaction.addToHistory.of(false)]
    effects.push(exact.of(new BufferText(text)))
  }
  if (external || threads !== before.doc.threads) effects.push(updateThreads.of(threads ?? []))
  if (effects.length) view.dispatch({ ...edit, effects })
  if (now.entries !== before.entries) refreshLinks(view.contentDOM, now.entries)
  coverOf(view)?.changed()
}
