import { Suspense, forwardRef, lazy, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ContextMenu } from '@base-ui/react/context-menu'
import {
  ClipboardPaste,
  Copy,
  Images,
  MessageSquarePlus,
  Paperclip,
  Search,
  TextSelect,
  MoveHorizontal,
  RotateCcw,
  Code,
  PenLine,
  Trash2,
} from 'lucide-react'
import { getCM, vim } from '@replit/codemirror-vim'
import { acceptCompletion } from '@codemirror/autocomplete'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  selectAll,
} from '@codemirror/commands'
import { indentUnit, syntaxHighlighting } from '@codemirror/language'
import { deleteMarkupBackward } from '@codemirror/lang-markdown'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { findPanel } from './FindPanel'
import { liveData } from './liveData'
import { noteHover } from './noteHover'
import { equations, leaveEquation } from './equation'
import { ImageSlot, type Ask } from './ImageSlot'
import { imageSlot, insertBlock, newTable, showImage } from './insert'
import { pictureTypes, refreshLinks } from './embeds'
import { slashCommands, type TemplateCommands } from './slash'
import { drafting, propertyDraft } from './PropertyTable'
import {
  Compartment,
  EditorState,
  Prec,
  Transaction,
  type Extension,
  type StateEffect,
  type TransactionSpec,
} from '@codemirror/state'
import {
  drawSelection,
  dropCursor,
  EditorView,
  keymap,
  lineNumbers,
  placeholder,
  tooltips,
} from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { BackCloses } from '../ui/BackCloses'
import { copyImage, copyText } from '../ui/clipboard'
import { headings } from '../markdown/headings'
import { bodyStart } from '../markdown/properties'
import { fileDrop } from '../ui/fileDrop'
import { keyboardClosed, shareTouch, touchMenu } from '../ui/typing'
import type { Entry } from '../api'
import type { BlockKind, EditorHandle, EditorProps } from './types'
import type { Patch, SourceRange } from '../markdown/passages'
import { BufferText, Snapshots, buffer, changesBetween, exact, selection } from './buffer'
import { openTable } from './table'
import { highlightCells, selectedCells } from './tableSelection'
import { FOLD_MOTION, foldMotion } from './foldMotion'
import { activeFormats, currentBlock, formatKeys, formatSelection } from './format'
import { blockEdges, separateBlocks } from './edges'
import { headerEdges } from './headerEdges'
import { besideBlocks, clipboard, edgeTyping, galleryEdits } from './input'
import { lineHints } from './hints'
import { newLines } from './newLine'
import { literalTyping } from './literal'
import { indentItems, outdentItems } from './listIndent'
import { continueMarkdown } from './enter'
import { dragLink } from '../vault/links'
import { markdownSupport } from '../markdown/grammar'
import { wikiPicker } from './completions'
import { applyLayout, composing, preview } from './preview'
import { redraw } from './reveal'
import type { RecentEditors } from './recent'
import { blockMenus, drawEvent, type BlockMenu } from './widgets'
import { imageTarget } from './imageReference'
import { markPassages, passageHighlights, widgetThreads, threads, updateThreads } from './threads'
import { invisibles } from './invisibles'
import { sourcePreview } from './sourcePreview'
import { tagSuggestions } from './tagInput'
import {
  blankClicks,
  blankKeys,
  emptyPage,
  emptyPageSlot,
  filling,
  fillTitle,
  focusBlank,
  templateEdit,
} from './blanks'
import { previewTemplate, TemplateOffer } from './TemplateOffer'
import { keys } from '../ui/shortcuts'
import { isTemplate, readTemplate, templates } from '../vault/templates'
import { pageTitle } from '../vault/titles'
import './editor.css'
import { errorMessage } from '../lib/errors'

// The drawing tools load Fabric.js only when someone opens them.
const Annotator = lazy(() => import('./Annotator').then((module) => ({ default: module.Annotator })))

const mode = new Compartment(),
  theme = new Compartment(),
  whitespace = new Compartment()
const darkTheme = EditorView.theme({}, { dark: true })
// "/" is an ordinary character in Source.
const modeExtensions = (source: boolean) =>
  source ? [lineNumbers(), placeholder('Start writing…')] : placeholder('Write, or type / for commands')

interface MountedEditor {
  view: EditorView
  restored: boolean
  attach(files: File[], point?: { x: number; y: number }): void
  destroy(): void
}

// A long press on text selects it, and the phone brings its handles and a menu.
// Ours would cover both and close the keyboard, so there it is only for blocks
// without text of their own.
const pressable = '.fr-picture, .fr-diagram, .fr-math, .fr-inlineMath'
function selectable(target: EventTarget | null) {
  if (!(target instanceof Element)) return true
  return !target.closest(pressable) || !!target.closest('.fr-projection')
}

// The first long press also focuses the editor. CodeMirror would then set a
// selection of its own: the same one again if an earlier redraw asked for it,
// which makes Android hide the handles, or the old caret if the pressed text is
// rendered and can't be edited.
function keepSelection(view: EditorView, target: EventTarget | null) {
  const { docView } = view as unknown as { docView?: { forceSelection: boolean } }
  if (docView) docView.forceSelection = false
  if (target instanceof HTMLElement && !target.isContentEditable) view.contentDOM.blur()
}

// Panels that follow the reading position, such as the outline.
const readers = new WeakMap<EditorView, Set<() => void>>()

// A caret in the YAML header would reveal it and write into it, so a note
// opens with the caret on its first line of text.
function firstLine(text: string) {
  const start = bodyStart(text)
  const blank = start ? /^(?:[^\S\r\n]*(?:\r\n?|\n))*/.exec(text.slice(start))![0].length : 0
  return new BufferText(text).cm(start + blank)
}

const barSpace = (view: EditorView) =>
  parseFloat(getComputedStyle(view.dom).getPropertyValue('--bar-space')) || 0

function mount(
  host: HTMLElement,
  spacer: HTMLElement,
  props: () => EditorProps,
  snapshots: Snapshots,
  recent: RecentEditors,
  insert: (view: EditorView, kind: BlockKind) => void,
  // Shown on an empty page.
  offer: HTMLElement,
  templates: TemplateCommands,
): MountedEditor {
  const initial = props()
  const cached = recent.take(initial.doc.id, initial.doc.text)
  const { extension, upload } = clipboard(props)
  let bottom = spacer.clientHeight
  let hadSelection = false
  let selectedByUser = false
  const measure = {
    read(view: EditorView) {
      const cells = selectedCells(view)
      if (cells) return { range: cells.range, rect: cells.bounds() }
      const main = view.state.selection.main,
        range = selection(view.state)
      if (!range || !selectedByUser) return { range, rect: null }
      const first = view.coordsAtPos(main.from, 1),
        last = view.coordsAtPos(main.to, -1)
      const bounds = view.scrollDOM.getBoundingClientRect()
      const visible = (point: typeof first) =>
        point && point.bottom >= bounds.top && point.top <= bounds.bottom - bottom
      const top = visible(first) ? first! : visible(last) ? last! : null
      if (!top) {
        // A long selection can span both viewport edges. Both endpoints
        // can also belong to CodeMirror lines that are no longer mounted.
        const pos = view.lineBlockAtHeight(bounds.top + 16 - view.documentTop).from
        if (pos < main.from || pos > main.to) return { range, rect: null }
        const body = view.contentDOM.getBoundingClientRect()
        return { range, rect: new DOMRect(body.left, bounds.top + 8, body.width, 20) }
      }
      const end = visible(last) ? last! : top
      const left = Math.min(top.left, end.left),
        right = Math.max(top.right, end.right)
      return { range, rect: new DOMRect(left, top.top, right - left, top.bottom - top.top) }
    },
    write({ range, rect }: { range: SourceRange | null; rect: DOMRect | null }) {
      if (range || hadSelection) props().onSelection(range, rect)
      hadSelection = !!range
    },
  }
  const extensions: Extension = [
    cached ? buffer : buffer.init(() => new BufferText(initial.doc.text)),
    history(),
    initial.vimMode ? Prec.highest(vim({ status: true })) : [],
    // Native selection follows actual glyphs across line padding, block
    // replacements and table cells. Vim needs the synthetic block cursor.
    initial.vimMode ? drawSelection() : [],
    dropCursor(),
    EditorView.lineWrapping,
    indentUnit.of('  '),
    EditorView.contentAttributes.of({
      'aria-label': 'Markdown editor',
      spellcheck: 'false',
      autocapitalize: 'sentences',
    }),
    theme.of(initial.dark ? darkTheme : []),
    mode.of(modeExtensions(initial.source)),
    emptyPageSlot(offer),
    whitespace.of(invisibles(initial.invisibles)),
    threads(props),
    // Keep the caret clear of the top bar that floats over the note.
    EditorView.scrollMargins.of((view) => ({ bottom, top: 10 + barSpace(view) })),
    // Menus that open at the caret stay clear of that bar and of the chat bar.
    tooltips({
      tooltipSpace(view) {
        const { top, left, bottom: end, right } = view.dom.getBoundingClientRect()
        return { top: top + barSpace(view), left, bottom: end - bottom, right }
      },
    }),
    Prec.highest(
      keymap.of([
        { key: 'Enter', run: acceptCompletion },
        { key: 'Enter', run: leaveEquation },
        { key: 'Enter', run: continueMarkdown },
        { key: 'Backspace', run: deleteMarkupBackward },
        { key: 'Tab', run: acceptCompletion },
        blankKeys(props),
        { key: 'Tab', run: indentItems, shift: outdentItems },
      ]),
    ),
    extension,
    filling,
    blankClicks,
    edgeTyping,
    lineHints,
    newLines,
    // The last of these filters sees an edit first: equations keeps an open one
    // whole, headerEdges keeps text out of the YAML header, blockEdges stops
    // edits that would break a block, besideBlocks keeps text off a block's own
    // line, formatKeys places the text, separateBlocks adds blank lines around it
    // and literalTyping escapes its markers.
    literalTyping,
    separateBlocks,
    formatKeys,
    besideBlocks,
    galleryEdits,
    blockEdges,
    headerEdges,
    equations,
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
    propertyDraft,
    EditorView.updateListener.of((update) => {
      if (update.selectionSet || update.docChanged || update.geometryChanged)
        readers.get(update.view)?.forEach((read) => read())
    }),
    search({ top: true, literal: true, createPanel: findPanel }),
    keymap.of([indentWithTab, ...searchKeymap, ...defaultKeymap, ...historyKeymap]),
    EditorView.domEventObservers({
      scroll(_, editor) {
        props().onScroll(editor.scrollDOM.scrollTop)
        if (hadSelection || !editor.state.selection.main.empty) editor.requestMeasure(measure)
      },
      compositionstart(_, editor) {
        editor.dispatch({ effects: composing.of(true) })
      },
      compositionend(_, editor) {
        queueMicrotask(() => {
          if (editor.dom.isConnected) editor.dispatch({ effects: composing.of(false) })
        })
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.startState.field(passageHighlights) !== update.state.field(passageHighlights))
        highlightCells(update.view)
      // A jump or a mapped range after an AI edit still describes a passage,
      // but only an explicit pointer or keyboard selection opens its toolbar.
      for (const tr of update.transactions) {
        // Formatting it keeps the toolbar for the next style.
        if (tr.docChanged || tr.selection)
          selectedByUser = tr.isUserEvent('select') || (selectedByUser && tr.isUserEvent('input.format'))
      }
      if (update.docChanged) {
        const remote = update.transactions.some((tr) => tr.annotation(Transaction.remote))
        snapshots.update(update.changes, remote)
        if (!remote) {
          const current = props()
          const changed = update.transactions.filter((tr) => tr.docChanged)
          const anchors = changed.length === 1 ? widgetThreads(changed[0], current.doc) : []
          current.onChange(update.state.field(buffer).text)
          for (const thread of anchors)
            void current.saveThread(thread).catch((error) => current.onError(error.message))
        }
      }
      if (
        update.selectionSet ||
        update.docChanged ||
        (update.geometryChanged && !update.state.selection.main.empty)
      ) {
        update.view.requestMeasure(measure)
      }
    }),
  ]
  const view = new EditorView({
    parent: host,
    state: cached
      ? cached.restore(extensions)
      : EditorState.create({
          doc: initial.doc.text,
          selection: { anchor: firstLine(initial.doc.text) },
          extensions,
        }),
    scrollTo: cached?.scroll,
  })
  const events = new AbortController()
  noteHover(view.contentDOM, props, events.signal)
  const measureGrid = () => {
    if (hadSelection || document.activeElement?.closest('.fr-grid')) view.requestMeasure(measure)
  }
  document.addEventListener('selectionchange', measureGrid, { signal: events.signal })
  view.contentDOM.addEventListener('select', measureGrid, { signal: events.signal })
  view.contentDOM.addEventListener('focusout', measureGrid, { signal: events.signal })
  view.contentDOM.addEventListener('scroll', measureGrid, { signal: events.signal, capture: true })
  const cm = getCM(view)
  if (cm) cm.save = () => props().onSave()
  let floor = view.scrollDOM.getBoundingClientRect().bottom - bottom
  const observer = new ResizeObserver(() => {
    const previous = floor
    bottom = spacer.clientHeight
    floor = view.scrollDOM.getBoundingClientRect().bottom - bottom
    if (!view.state.selection.main.empty) view.requestMeasure(measure)
    if (view.hasFocus && floor < previous) {
      const point = view.coordsAtPos(view.state.selection.main.head)
      if (point && point.bottom > floor && point.top < previous) {
        view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) })
      }
    }
  })
  observer.observe(spacer)
  observer.observe(view.scrollDOM)
  return {
    view,
    restored: !!cached,
    attach(files, point) {
      if (point) view.dispatch({ selection: { anchor: view.posAtCoords(point, false) } })
      view.focus()
      const { from, to } = view.state.selection.main
      void upload(view, files, from, to)
    },
    destroy() {
      observer.disconnect()
      events.abort()
      CSS.highlights?.delete('folio-passages')
      recent.remember(initial.doc.id, {
        state: view.state,
        viewport: view.viewport,
        scroll: view.scrollSnapshot(),
      })
      view.destroy()
    },
  }
}

const Editor = forwardRef<EditorHandle, EditorProps & { recent: RecentEditors }>(function Editor(props, ref) {
  const host = useRef<HTMLDivElement>(null),
    spacer = useRef<HTMLDivElement>(null),
    heading = useRef<HTMLDivElement>(null)
  const latest = useRef(props),
    current = useRef<MountedEditor>(null!),
    snapshots = useRef<Snapshots>(null!)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const [hasSelection, setHasSelection] = useState(false)
  const [block, setBlock] = useState<BlockMenu>()
  // Back in the editor, a phone opens its keyboard. After a long press on a
  // picture that is only wanted if the note was being written.
  const reading = useRef(false)
  function resizeBlock(reset: boolean) {
    if (!block) return
    const { view } = current.current
    const base = view.state.field(buffer).text
    const layout = reset ? { reset: true } : { fullWidth: true }
    if (!applyLayout(view, props, base, [{ ...block.block, layout }]))
      props.onError('Select a single block to resize.')
  }
  const [image, setImage] = useState<{ host: HTMLElement; ask?: Ask } | null>(null)
  const [drawing, setDrawing] = useState<{ range: SourceRange; entry: Entry }>()
  const drawable = /\.(png|jpe?g|webp)$/i
  useLayoutEffect(() => {
    const element = host.current!
    const listener = (event: Event) => {
      const range = (event as CustomEvent<SourceRange>).detail
      const { doc, entries, onError } = latest.current
      const target = imageTarget(range.quote, doc.path, entries, drawable)
      if (target) setDrawing({ range, entry: target.entry })
      else onError('Only PNG, JPEG and WebP pictures stored in the vault can be drawn on.')
    }
    // The menu listens further up, also to keep the phone from showing its own.
    const press = (event: MouseEvent) => {
      const touch = touchMenu(event)
      if (!touch || (touch === 'press' && !selectable(event.target))) return
      event.stopPropagation()
      keepSelection(current.current.view, event.target)
    }
    element.addEventListener(drawEvent, listener)
    element.addEventListener('contextmenu', press)
    return () => {
      element.removeEventListener(drawEvent, listener)
      element.removeEventListener('contextmenu', press)
    }
  }, [])
  // Point the picture's link at another file in one undoable edit. Find the
  // link again if the note changed while the drawing dialog was open.
  function relink(range: SourceRange, path: string) {
    const { view } = current.current
    const { doc, entries } = latest.current
    const source = view.state.field(buffer)
    let from = range.from
    if (source.text.slice(from, range.to) !== range.quote) {
      from = source.text.indexOf(range.quote)
      if (from < 0 || source.text.includes(range.quote, from + 1)) return false
    }
    const target = imageTarget(range.quote, doc.path, entries, drawable)
    if (!target) return false
    view.dispatch({
      changes: {
        from: source.cm(from),
        to: source.cm(from + range.quote.length),
        insert: target.replace(path),
      },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.draw',
    })
    return true
  }
  const picker = useRef<HTMLInputElement>(null)
  const open = (types = '') => {
    picker.current!.accept = types
    picker.current!.click()
  }
  // Both the insert menu and "/" commands add blocks; images and files need this component.
  const insertKind = (view: EditorView, kind: BlockKind) => {
    if (kind === 'file') open()
    else if (kind === 'pictures') open(pictureTypes)
    else if (kind === 'image' || kind === 'generate' || kind === 'linked') {
      const host = showImage(view)
      if (host) setImage({ host, ask: kind === 'image' ? undefined : kind })
    } else if (kind === 'table') openTable(view, insertBlock(view, kind)!, newTable, latest.current.source)
    else insertBlock(view, kind)
  }
  const [offer] = useState(() => document.createElement('div'))
  async function addTemplate(view: EditorView, entry: Entry, from: number, to: number) {
    const { doc, read } = latest.current
    const typed = view.state.sliceDoc(from, to)
    try {
      const text = await readTemplate(entry, doc.path, read)
      if (!view.dom.isConnected || view.state.sliceDoc(from, to) !== typed) return
      const title = pageTitle(latest.current.pageTitle())
      view.dispatch(templateEdit(view.state, text, { title }, { from, to }))
      view.focus()
    } catch (error) {
      latest.current.onError(errorMessage(error))
    }
  }
  useLayoutEffect(() => {
    const root = host.current!.closest<HTMLElement>('.folio-editor')!
    return fileDrop(root, (files, event) => {
      current.current.attach(files, { x: event.clientX, y: event.clientY })
    })
  }, [])
  useLayoutEffect(() => {
    snapshots.current = new Snapshots()
    const editor = mount(
      host.current!,
      spacer.current!,
      () => latest.current,
      snapshots.current,
      props.recent,
      insertKind,
      offer,
      {
        list: () => templates(latest.current.entries).filter((entry) => entry.id !== latest.current.doc.id),
        insert: (view, entry, from, to) => void addTemplate(view, entry, from, to),
        // The menu places it once, so wait for its size.
        preview: (entry) => () =>
          new Promise((resolve) => {
            const dom = document.createElement('div')
            dom.className = 'fr-widget'
            const destroy = previewTemplate(dom, entry, latest.current)
            new MutationObserver((_, observer) => {
              observer.disconnect()
              resolve({ dom, destroy })
            }).observe(dom, { childList: true })
          }),
      },
    )
    current.current = editor
    setScroller(editor.view.scrollDOM)
    return () => editor.destroy()
  }, [])
  useLayoutEffect(() => {
    if (!scroller) return
    // A sibling of the editable content scrolls with it, without introducing
    // synthetic offsets into the document, selections or undo history.
    const { view } = current.current
    const row = heading.current!,
      body = view.contentDOM
    const size = {
      read() {
        const left = body.offsetLeft
        const width = body.offsetWidth
        const style = getComputedStyle(scroller)
        const reserve = parseFloat(style.paddingRight)
        const rail = body.closest('.document-area')?.querySelector('.ai-margin')
        const right = rail
          ? rail.getBoundingClientRect().left - scroller.getBoundingClientRect().left - 16
          : scroller.clientWidth - reserve
        // A margin thread changes the available space, and the comments
        // sidebar also changes the scroller itself. Keep the same canvas in
        // both cases and let the individual block scroll when necessary.
        const panel = scroller.closest('.workspace')?.querySelector<HTMLElement>(':scope > .review-panel')
        const panelStyle = panel && getComputedStyle(panel)
        const panelWidth =
          panel && panelStyle && panelStyle.position === 'static'
            ? panel.offsetWidth + parseFloat(panelStyle.marginRight)
            : 0
        const edge = parseFloat(style.paddingLeft) + parseFloat(style.getPropertyValue('--ed-gutter'))
        const full = Math.min(8192, Math.max(width, scroller.clientWidth + panelWidth - 2 * edge))
        const inset = Math.max(0, left - edge)
        const visible = Math.max(width + inset, right - edge)
        // A gallery goes past the page's margins, up to its edges or the comments.
        const bleed = rail ? right : scroller.clientWidth
        return { left, width, height: row.offsetHeight, full, inset, visible, edge, bleed }
      },
      write({
        left,
        width,
        height,
        full,
        inset,
        visible,
        edge,
        bleed,
      }: {
        left: number
        width: number
        height: number
        full: number
        inset: number
        visible: number
        edge: number
        bleed: number
      }) {
        scroller.style.setProperty('--ed-full', full + 'px')
        scroller.style.setProperty('--ed-text', width + 'px')
        scroller.style.setProperty('--ed-inset', inset + 'px')
        scroller.style.setProperty('--ed-visible', visible + 'px')
        scroller.style.setProperty('--ed-margin', edge + 'px')
        scroller.style.setProperty('--ed-bleed', bleed + 'px')
        row.style.left = `${left}px`
        row.style.width = `${width}px`
        scroller.style.setProperty('--ed-title-height', `${height}px`)
      },
    }
    size.write(size.read())
    const resize = new ResizeObserver(() => view.requestMeasure(size))
    resize.observe(row)
    resize.observe(body)
    resize.observe(scroller)
    const rail = new MutationObserver(() => view.requestMeasure(size))
    const layer = host.current?.closest('.document-area')?.querySelector('.ai-layer')
    if (layer) rail.observe(layer, { childList: true })
    return () => {
      rail.disconnect()
      resize.disconnect()
    }
  }, [scroller, props.source])
  useLayoutEffect(() => {
    const prev = latest.current,
      view = current.current.view,
      effects: StateEffect<unknown>[] = []
    latest.current = props
    const { doc } = props,
      source = view.state.field(buffer)
    const tr: TransactionSpec = { effects }
    if (props.source !== prev.source) {
      effects.push(view.scrollSnapshot(), mode.reconfigure(modeExtensions(props.source)))
    }
    if (props.dark !== prev.dark) effects.push(theme.reconfigure(props.dark ? darkTheme : []))
    if (props.invisibles !== prev.invisibles)
      effects.push(whitespace.reconfigure(invisibles(props.invisibles)))
    if (
      prev.source !== props.source ||
      prev.revealMarkup !== props.revealMarkup ||
      prev.dark !== props.dark ||
      props.entries !== prev.entries ||
      prev.doc.path !== doc.path
    )
      effects.push(redraw.of(null))
    const external = doc.text !== prev.doc.text && doc.text !== source.text
    if (external) {
      tr.changes = changesBetween(source.text, doc.text)
      tr.annotations = [Transaction.remote.of(true), Transaction.addToHistory.of(false)]
      effects.push(exact.of(new BufferText(doc.text)))
    }
    if (doc.threads !== prev.doc.threads || external) effects.push(updateThreads.of(doc.threads ?? []))
    if (effects.length) view.dispatch(tr)
    if (props.entries !== prev.entries) refreshLinks(view.contentDOM, props.entries)
  }, [props])
  useImperativeHandle(ref, () => {
    const { view } = current.current
    return {
      focus() {
        view.focus()
      },
      openFirstLine() {
        const { doc } = view.state
        // Properties stay first. The new line goes right after them.
        const front = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(doc.toString())
        const at = front ? front[0].length : 0
        // An empty page needs no new line, only the caret.
        const empty = !doc.sliceString(at).trim()
        view.dispatch({
          changes: empty ? undefined : { from: at, insert: view.state.lineBreak },
          selection: { anchor: at },
          scrollIntoView: true,
          // Not plain input: that would move the line break past a hidden
          // list or heading marker on the first line.
          userEvent: 'input.title',
          annotations: isolateHistory.of('full'),
        })
        view.focus()
      },
      fillTitle(title) {
        fillTitle(view, title, latest.current)
      },
      focusBlank() {
        return !isTemplate(latest.current.doc.path) && focusBlank(view, latest.current.source)
      },
      addProperties() {
        if (/^\uFEFF?---[ \t]*\r?\n/.test(view.state.doc.sliceString(0, 8))) return
        view.dispatch({ effects: [drafting.of(true), EditorView.scrollIntoView(0)] })
      },
      find() {
        openSearchPanel(view)
      },
      blockType() {
        return currentBlock(view.state)
      },
      formats() {
        const cells = selectedCells(view)
        if (!cells) return activeFormats(view.state)
        return cells.single ? activeFormats(view.state.update({ selection: cells.selection }).state) : []
      },
      getText() {
        return snapshots.current.capture(view.state.field(buffer))
      },
      applyLayout(base, edits) {
        return applyLayout(view, latest.current, base, edits)
      },
      highlightPassages(ranges) {
        if (!view.dom.isConnected) return
        view.dispatch({ effects: markPassages.of(ranges) })
      },
      getSelection() {
        return selectedCells(view)?.range ?? selection(view.state)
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
      readingOffset() {
        const bounds = view.scrollDOM.getBoundingClientRect()
        const caret = view.coordsAtPos(view.state.selection.main.head)
        const pos =
          caret && caret.bottom > bounds.top && caret.top < bounds.bottom
            ? view.state.selection.main.head
            : view.lineBlockAtHeight((bounds.top + bounds.bottom) / 2 - view.documentTop).from
        return view.state.field(buffer).raw(pos)
      },
      watchReading(update) {
        const listeners = readers.get(view) ?? new Set()
        readers.set(view, listeners)
        listeners.add(update)
        view.scrollDOM.addEventListener('scroll', update, { passive: true })
        return () => {
          listeners.delete(update)
          view.scrollDOM.removeEventListener('scroll', update)
        }
      },
      coordsAt(offset) {
        const source = view.state.field(buffer)
        if (offset < 0 || offset > source.text.length) return null
        const pos = source.cm(offset)
        function visibleBlock(element: Element) {
          const bounds = element.getBoundingClientRect()
          const top = Math.min(
            bounds.bottom,
            Math.max(bounds.top, view.scrollDOM.getBoundingClientRect().top + 8),
          )
          return new DOMRect(bounds.left, top, bounds.width, bounds.bottom - top)
        }
        // CodeMirror treats an entire HTML figure as a single replacement.
        // Multiple pictures in it can have different vertical positions.
        if (/^<img\b/i.test(view.state.sliceDoc(pos, pos + 5))) {
          for (const slot of view.contentDOM.querySelectorAll<HTMLElement>('[data-image-offset]')) {
            const host = slot.closest('.folio-rendered, .folio-inline-rendered')
            if (
              host &&
              !slot.closest('.fr-editing') &&
              view.posAtDOM(host) + Number(slot.dataset.imageOffset) === pos
            )
              return visibleBlock(slot)
          }
        }
        for (const host of view.contentDOM.querySelectorAll<HTMLElement>('.folio-rendered')) {
          if (view.posAtDOM(host) !== pos) continue
          return visibleBlock(host)
        }
        const rect = view.coordsAtPos(pos)
        if (!rect) return null
        return new DOMRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top)
      },
      format(kind) {
        const cells = selectedCells(view)
        if (cells) {
          if (!cells.single) return
          const state = view.state.update({ selection: cells.selection }).state
          view.dispatch({
            ...formatSelection(state, kind),
            scrollIntoView: false,
            effects: view.scrollSnapshot(),
          })
        } else view.dispatch(formatSelection(view.state, kind))
        view.focus()
      },
      dropNote(entry, x, y) {
        const bounds = view.scrollDOM.getBoundingClientRect()
        if (
          entry.deleted ||
          entry.kind === 'folder' ||
          x < bounds.left ||
          x >= bounds.right ||
          y < bounds.top ||
          y >= bounds.bottom
        )
          return
        const from = view.posAtCoords({ x, y }, false)
        const { doc, entries } = latest.current
        const insert = dragLink(entry, doc.path, entries)
        view.dispatch({
          changes: { from, insert },
          selection: { anchor: from + insert.length },
          userEvent: 'input.drop',
          scrollIntoView: true,
        })
        view.focus()
      },
      scrollTop() {
        return view.scrollDOM.scrollTop
      },
      restoreScroll(top) {
        if (!current.current.restored) view.scrollDOM.scrollTop = top
      },
      jump(target, to) {
        const value = view.state.field(buffer)
        let from: number | undefined
        if (typeof target === 'number') from = target
        else {
          const name = target.replace(/^#/, '').trim()
          if (!name) from = 0
          else if (/^\^[\w-]+$/.test(name)) {
            const id = new RegExp(`(?:^|[ \\t])\\${name}[ \\t]*$`, 'm').exec(value.text)
            if (id) from = id.index + id[0].indexOf('^')
          } else {
            const items = headings(value.text)
            from = (
              items.find((item) => item.slug === name) ??
              items.find((item) => item.title.toLowerCase() === name.toLowerCase())
            )?.from
          }
        }
        if (from == null) {
          latest.current.onError('Heading or block not found')
          return
        }
        const anchor = value.cm(Math.max(0, Math.min(from, value.text.length)))
        const head = to == null ? anchor : value.cm(Math.max(0, Math.min(to, value.text.length)))
        view.dispatch({
          selection: { anchor, head },
          effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
        })
        view.focus()
      },
      insert(text) {
        view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input', scrollIntoView: true })
        view.focus()
      },
      insertBlock(kind) {
        insertKind(view, kind)
      },
      apply(base, patches, mapped?: (patches: Patch[]) => void) {
        const change = snapshots.current.prepare(base, patches, view.state.field(buffer))
        if (!change) return false
        view.dispatch({
          changes: change.edits,
          effects: exact.of(change.source),
          annotations: isolateHistory.of('full'),
          userEvent: mapped ? 'input.ai.thread' : 'input.ai',
        })
        mapped?.(change.mapped)
        return true
      },
    }
  }, [])
  async function pasteText() {
    const { view } = current.current
    try {
      const text = await navigator.clipboard.readText()
      if (!text || !view.dom.isConnected) return
      view.dispatch({ ...view.state.replaceSelection(text), userEvent: 'input.paste', scrollIntoView: true })
      view.focus()
    } catch {
      props.onError(`Could not access the clipboard. Use ${keys('Mod-v')} to paste.`)
    }
  }
  return (
    <div
      className={`folio-editor ${props.source ? 'is-source' : 'is-live'}${props.comments ? '' : ' no-comments'}${props.invisibles ? ' show-invisibles' : ''}`}
    >
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        onChange={(event) => {
          const { files } = event.target
          if (files?.length) current.current.attach(Array.from(files))
          event.target.value = ''
        }}
      />
      <ContextMenu.Root
        onOpenChange={(shown, { event }) => {
          if (!shown) return
          const { view } = current.current
          const { from, to } = view.state.selection.main
          const target = event.target instanceof Element ? event.target : null
          const host = target?.closest<HTMLElement>('.folio-rendered, .folio-inline-rendered')
          // A picture can be a link, and its own toolbar covers most of a small one.
          const own =
            !target?.closest('.fr-projection') &&
            (target?.closest('.fr-picture, .fr-block-tools') || !target?.closest('button, a, textarea'))
          const actions = host && target && own ? blockMenus.get(host)?.(target) : undefined
          setBlock(actions)
          if (actions) return
          if (event instanceof MouseEvent && event.button === 2) {
            const anchor = view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
            if (anchor < from || anchor > to) view.dispatch({ selection: { anchor } })
          }
          setHasSelection(!view.state.selection.main.empty)
        }}
      >
        <ContextMenu.Trigger
          className="folio-editor-host"
          ref={host}
          onPointerDown={(event) => {
            reading.current =
              event.pointerType === 'touch' && (keyboardClosed() || !current.current.view.hasFocus)
          }}
          onTouchStart={(event) => {
            shareTouch(event)
            if (selectable(event.target)) event.preventBaseUIHandler()
          }}
        />
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="z-50">
            <ContextMenu.Popup
              className="menu"
              aria-label="Editor actions"
              finalFocus={() => !reading.current}
            >
              {block ? (
                <>
                  {props.comments && (
                    <ContextMenu.Item onClick={block.comment}>
                      <MessageSquarePlus /> Comment
                    </ContextMenu.Item>
                  )}
                  {block.draw && (
                    <ContextMenu.Item onClick={block.draw}>
                      <PenLine /> Draw on image
                    </ContextMenu.Item>
                  )}
                  {block.image && (
                    <ContextMenu.Item onClick={() => void copyImage(block.image!, props.onError)}>
                      <Images /> Copy image
                    </ContextMenu.Item>
                  )}
                  {block.resizes && (
                    <>
                      <ContextMenu.Item onClick={() => resizeBlock(false)}>
                        <MoveHorizontal /> Full width
                      </ContextMenu.Item>
                      <ContextMenu.Item onClick={() => resizeBlock(true)}>
                        <RotateCcw /> Reset size
                      </ContextMenu.Item>
                    </>
                  )}
                  <ContextMenu.Item onClick={block.edit}>
                    <Code /> Show source
                  </ContextMenu.Item>
                  <ContextMenu.Item onClick={() => void copyText(block.range.quote, props.onError)}>
                    <Copy /> Copy Markdown
                  </ContextMenu.Item>
                  {block.remove && (
                    <>
                      <ContextMenu.Separator />
                      <ContextMenu.Item className="danger" onClick={block.remove}>
                        <Trash2 /> Delete {block.video ? 'video' : 'image'}
                      </ContextMenu.Item>
                    </>
                  )}
                </>
              ) : (
                <>
                  <ContextMenu.Item onClick={() => open()}>
                    <Paperclip /> Attach files…
                  </ContextMenu.Item>
                  {hasSelection && props.comments && (
                    <ContextMenu.Item
                      onClick={() => {
                        const range = selection(current.current.view.state)
                        if (range) props.onMediaComment(range, true)
                      }}
                    >
                      <MessageSquarePlus /> Comment
                    </ContextMenu.Item>
                  )}
                  {hasSelection && (
                    <ContextMenu.Item
                      onClick={() => {
                        const range = selection(current.current.view.state)
                        if (range) void copyText(range.quote, props.onError)
                      }}
                    >
                      <Copy /> Copy
                    </ContextMenu.Item>
                  )}
                  <ContextMenu.Item onClick={pasteText}>
                    <ClipboardPaste /> Paste text
                  </ContextMenu.Item>
                  <ContextMenu.Item onClick={() => selectAll(current.current.view)}>
                    <TextSelect /> Select all
                  </ContextMenu.Item>
                  <ContextMenu.Item onClick={() => openSearchPanel(current.current.view)}>
                    <Search /> Find in note
                  </ContextMenu.Item>
                </>
              )}
              <BackCloses />
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {scroller &&
        createPortal(
          <div className="folio-editor-heading" ref={heading}>
            {props.title}
          </div>,
          scroller,
        )}
      {!isTemplate(props.doc.path) &&
        emptyPage(props.doc.text) &&
        createPortal(
          <TemplateOffer
            props={props}
            pick={(entry) => {
              const { view } = current.current
              const end = view.state.doc.length
              void addTemplate(view, entry, end, end)
            }}
          />,
          offer,
        )}
      {image &&
        createPortal(
          <ImageSlot
            view={current.current.view}
            ask={image.ask}
            model={props.imageModel}
            attach={props.onFiles}
            close={() => setImage(null)}
          />,
          image.host,
        )}
      {drawing && (
        <Suspense fallback={null}>
          <Annotator
            key={drawing.range.from + drawing.range.quote}
            entry={drawing.entry}
            entries={props.entries}
            assetURL={props.assetURL}
            save={async (file) => {
              const saved = await props.onUpload(file)
              if (!relink(drawing.range, saved.path))
                throw new Error(
                  `The picture moved while you were drawing. The drawing is saved as ${saved.path}.`,
                )
              setDrawing(undefined)
            }}
            restore={(original) => {
              if (!relink(drawing.range, original.path))
                props.onError('The picture moved while you were drawing, so its link was not changed.')
              setDrawing(undefined)
            }}
            close={() => setDrawing(undefined)}
          />
        </Suspense>
      )}
      <div className="folio-editor-clearance" ref={spacer} aria-hidden="true" />
    </div>
  )
})

export default Editor
