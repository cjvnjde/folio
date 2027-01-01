import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { openSearchPanel } from '@codemirror/search'
import type { EditorView } from '@codemirror/view'
import {
  ClipboardPaste,
  CodeXml,
  Copy,
  Images,
  Link,
  MessageCircle,
  MessageSquarePlus,
  SquareDashedMousePointer,
  MoveHorizontal,
  Paperclip,
  PenLine,
  Radical,
  RotateCcw,
  Search,
  SlidersHorizontal,
  TextSelect,
  Trash2,
  Workflow,
} from 'lucide-react'
import type { BlockLayout } from '../api'
import { BackCloses } from '../ui/BackCloses'
import { ContextBackdrop } from '../ui/ContextBackdrop'
import { copyImage, copyText } from '../ui/clipboard'
import { keys } from '../ui/shortcuts'
import { keyboardClosed, shareTouch, touchMenu } from '../ui/typing'
import { applyLayout } from './render/applyLayout'
import { selection } from './text/buffer'
import { takeKeys } from './render/openView'
import { openEquation, openView } from './text/presentation'
import { checkedWord } from './marks/spelling'
import { SpellingItems } from './marks/SpellingItems'
import { tableOffset } from './tables/tableSelection'
import { selectText } from './typing/headerEdges'
import type { EditorProps } from './types'
import { blockMenus, canvasMenus, type BlockMenu } from './render/blockMenu'

// A long press on text selects it, and the phone brings its handles and a menu.
// Ours would cover both and close the keyboard, so there it is only for blocks
// without text of their own.
const pressable = '.fr-picture, .fr-diagram, .folio-diagram, .fr-math, .fr-inlineMath'
function selectable(target: EventTarget | null) {
  if (!(target instanceof Element)) return true
  return !target.closest(pressable) || !!target.closest('.fr-projection')
}

// What is typed in a field of its own, such as a cell of a table, is not the text that
// our menu copies, pastes and selects.
const isField = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest('textarea, input:not([type=checkbox]), .fr-cell-editor')

// The first long press also focuses the editor. CodeMirror would then set a
// selection of its own: the same one again if an earlier redraw asked for it,
// which makes Android hide the handles, or the old caret if the pressed text is
// rendered and can't be edited.
function keepSelection(view: EditorView, target: EventTarget | null) {
  const { docView } = view as unknown as { docView?: { forceSelection: boolean } }
  if (docView) docView.forceSelection = false
  if (target instanceof HTMLElement && !target.isContentEditable) view.contentDOM.blur()
}

// What the menu does to the block under the pointer, if that has actions.
function blockUnder(target: Element | null) {
  const host = target?.closest<HTMLElement>('.folio-rendered, .folio-inline-rendered')
  if (!host || !target) return
  // Text that is selected in a file or another note can be copied.
  if (target.closest('.fr-projection') && window.getSelection()?.isCollapsed === false) return
  // A picture can be a link, and its own toolbar covers most of a small one.
  const own = target.closest('.fr-picture, .fr-block-tools') || !target.closest('button, a, textarea')
  return own ? blockMenus.get(host)?.(target) : undefined
}

// The word under the pointer, if Folio's check marks it or the owner added it.
function wordUnder(target: Element | null, event: Event, view: EditorView, { spelling }: EditorProps) {
  if (typeof spelling === 'string' || !target || !(event instanceof MouseEvent)) return
  const { clientX: x, clientY: y } = event
  const table = target.closest<HTMLTableElement>('table.fr-grid')
  const pos = table ? tableOffset(table, x, y) : target.closest('.cm-line') && view.posAtCoords({ x, y })
  const word = typeof pos === 'number' && checkedWord(view.state, pos, spelling)
  if (word) return { word, inTable: !!table, checker: spelling }
}

interface Props {
  props: EditorProps
  // The element that the editor is mounted in.
  host: RefObject<HTMLDivElement | null>
  view: () => EditorView
  attach: () => void
}

function BlockItems({ block, props, view }: Pick<Props, 'props' | 'view'> & { block: BlockMenu }) {
  const { comments, onError } = props
  const isEquation = block.kind === 'math' || block.kind === 'inlineMath'
  function resize(layout: BlockLayout) {
    if (!applyLayout(view(), props, [{ ...block.block, layout }])) onError('Select a single block to resize.')
  }
  return (
    <>
      {comments && (
        <ContextMenu.Item onClick={block.comment}>
          <MessageSquarePlus /> Comment
        </ContextMenu.Item>
      )}
      {comments && block.chat && (
        <ContextMenu.Item onClick={block.chat}>
          <MessageCircle /> Add to chat
        </ContextMenu.Item>
      )}
      {comments && block.frame && (
        <ContextMenu.Item onClick={block.frame}>
          <SquareDashedMousePointer /> Frame a part for the chat
        </ContextMenu.Item>
      )}
      {block.draw && (
        <ContextMenu.Item onClick={block.draw}>
          <PenLine /> Edit image
        </ContextMenu.Item>
      )}
      {block.image && (
        <ContextMenu.Item onClick={() => void copyImage(block.image!, onError)}>
          <Images /> Copy image
        </ContextMenu.Item>
      )}
      {block.widens && (
        <ContextMenu.Item onClick={() => resize({ fullWidth: true })}>
          <MoveHorizontal /> Full width
        </ContextMenu.Item>
      )}
      {block.resized && (
        <ContextMenu.Item onClick={() => resize({ reset: true })}>
          <RotateCcw /> Reset size
        </ContextMenu.Item>
      )}
      {block.openTools && (
        <ContextMenu.Item onClick={block.openTools}>
          {block.kind === 'mermaid' ? <Workflow /> : <SlidersHorizontal />}
          {`Edit ${block.subject}`}
        </ContextMenu.Item>
      )}
      {block.asLink && (
        <ContextMenu.Item onClick={block.asLink}>
          <Link /> Show as link
        </ContextMenu.Item>
      )}
      <ContextMenu.Item onClick={block.edit}>
        {isEquation ? <Radical /> : <CodeXml />} {isEquation ? 'Edit equation' : 'Show source'}
      </ContextMenu.Item>
      <ContextMenu.Item onClick={() => void copyText(block.range.quote, onError, 'Markdown copied')}>
        <Copy /> Copy Markdown
      </ContextMenu.Item>
      <ContextMenu.Separator />
      <ContextMenu.Item className="danger" onClick={block.remove}>
        <Trash2 /> Delete {block.subject}
      </ContextMenu.Item>
    </>
  )
}

function TextItems({ selected, props, view, attach }: Omit<Props, 'host'> & { selected: boolean }) {
  const { comments, onError, onMediaComment } = props
  async function paste() {
    try {
      const text = await navigator.clipboard.readText()
      const { state, dom } = view()
      if (!text || !dom.isConnected) return
      view().dispatch({ ...state.replaceSelection(text), userEvent: 'input.paste', scrollIntoView: true })
      view().focus()
    } catch {
      onError(`Could not access the clipboard. Use ${keys('Mod-v')} to paste.`)
    }
  }
  function comment() {
    const range = selection(view().state)
    if (range) onMediaComment(range, true)
  }
  function copy() {
    const range = selection(view().state)
    if (range) void copyText(range.quote, onError)
  }
  return (
    <>
      <ContextMenu.Item onClick={attach}>
        <Paperclip /> Attach files…
      </ContextMenu.Item>
      {selected && comments && (
        <ContextMenu.Item onClick={comment}>
          <MessageSquarePlus /> Comment
        </ContextMenu.Item>
      )}
      {selected && (
        <ContextMenu.Item onClick={copy}>
          <Copy /> Copy
        </ContextMenu.Item>
      )}
      <ContextMenu.Item onClick={paste}>
        <ClipboardPaste /> Paste text
      </ContextMenu.Item>
      <ContextMenu.Item onClick={() => selectText(view())}>
        <TextSelect /> Select all
      </ContextMenu.Item>
      <ContextMenu.Item onClick={() => openSearchPanel(view())}>
        <Search /> Find in note
      </ContextMenu.Item>
    </>
  )
}

// The element that holds the editor, and the menu for what is under the pointer.
export function EditorMenu({ props, host, view, attach }: Props) {
  const [selected, setSelected] = useState(false)
  const [block, setBlock] = useState<BlockMenu>()
  const [spelled, setSpelled] = useState<ReturnType<typeof wordUnder>>()
  const [canvas, setCanvas] = useState<ReturnType<NonNullable<ReturnType<typeof canvasMenus.get>>>>()
  const menuActions = useRef<ContextMenu.Root.Actions>(null)
  // Back in the editor, a phone opens its keyboard. After a long press on a
  // picture that is only wanted if the note was being written.
  const reading = useRef(false)
  // What was chosen can have moved the focus, for example into the search field or a comment.
  // An equation takes it once it is there.
  const returns = () => {
    const { activeElement } = document
    const isFree = !activeElement || activeElement === document.body || !!activeElement.closest('.menu')
    const { state } = view()
    if (canvas) canvas.focus()
    else if (isFree && !state.facet(openEquation)) {
      if (state.facet(openView)) takeKeys(view())
      else if (!reading.current) view().focus()
    }
    return false
  }
  useLayoutEffect(() => {
    const element = host.current!
    // The menu listens further up, also to keep the phone from showing its own.
    const press = (event: MouseEvent) => {
      const touch = touchMenu(event)
      // The browser has its own menu, which can also correct the spelling.
      const native = touch
        ? touch === 'handle' || selectable(event.target)
        : event.shiftKey || isField(event.target)
      if (!native) return
      event.stopPropagation()
      if (touch) keepSelection(view(), event.target)
    }
    element.addEventListener('contextmenu', press)
    return () => element.removeEventListener('contextmenu', press)
  }, [host, view])
  function open(event: Event) {
    const target = event.target instanceof Element ? event.target : null
    const diagram = target?.closest('.folio-diagram')
    const own = diagram && canvasMenus.get(diagram)?.(event as MouseEvent)
    setCanvas(own ?? undefined)
    if (own) return
    setSpelled(wordUnder(target, event, view(), props))
    const actions = blockUnder(target)
    setBlock(actions)
    if (actions) return
    const { state } = view()
    if (event instanceof MouseEvent && event.button === 2) {
      const { from, to } = state.selection.main
      const anchor = view().posAtCoords({ x: event.clientX, y: event.clientY }, false)
      if (anchor < from || anchor > to) view().dispatch({ selection: { anchor } })
    }
    setSelected(!view().state.selection.main.empty)
  }
  const layer = canvas ? 'folio-diagram-layer z-50' : 'z-50'
  return (
    <ContextMenu.Root actionsRef={menuActions} onOpenChange={(shown, { event }) => shown && open(event)}>
      <ContextMenu.Trigger
        className="folio-editor-host"
        ref={host}
        onPointerDown={(event) => {
          reading.current = event.pointerType === 'touch' && (keyboardClosed() || !view().hasFocus)
        }}
        onTouchStart={(event) => {
          shareTouch(event)
          if (selectable(event.target)) event.preventBaseUIHandler()
        }}
      />
      <ContextMenu.Portal>
        <ContextBackdrop layer={layer} actions={menuActions} />
        <ContextMenu.Positioner className={layer}>
          <ContextMenu.Popup className="menu" aria-label="Editor actions" finalFocus={returns}>
            {!canvas && spelled && <SpellingItems {...spelled} view={view} />}
            {canvas ? (
              canvas.items
            ) : block ? (
              <BlockItems block={block} props={props} view={view} />
            ) : (
              <TextItems selected={selected} props={props} view={view} attach={attach} />
            )}
            <BackCloses />
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
