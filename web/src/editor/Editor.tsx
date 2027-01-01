import {
  useCallback,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import type { EditorView } from '@codemirror/view'
import { fileDrop } from '../ui/fileDrop'
import { keepsBlanks } from '../vault/noteFolders'
import { isProject } from '../vault/projects'
import { emptyPage } from './insert/blanks'
import { knownFiles } from './displayMode'
import { EditorMenu } from './EditorMenu'
import { editorHandle } from './editorHandle'
import { pictureTypes } from '../vault/fileTypes'
import { ImageSlot, type Ask } from './media/ImageSlot'
import { EmojiPopover } from './insert/EmojiPopover'
import { insertBlock, newTable } from './insert/insert'
import { insertCanvas } from './whiteboard/insertCanvas'
import { insertSheet } from './sheet/insertSheet'
import { mountEditor, updateEditor, type MountedEditor } from './mount'
import { followPageSize } from './parts/pageSize'
import { showImage } from './media/pictureSlot'
import { RecorderSlot, startRecorder } from './marks/RecorderSlot'
import type { RecentEditors } from './recent'
import { openTable } from './tables/table'
import { templateCommands } from './insert/templateCommands'
import { TemplateOffer } from './insert/TemplateOffer'
import type { BlockKind, EditorHandle, EditorProps } from './types'
import './editor.css'

export default function Editor(props: EditorProps & { recent: RecentEditors; ref?: Ref<EditorHandle> }) {
  const { source, doc } = props
  const host = useRef<HTMLDivElement>(null),
    spacer = useRef<HTMLDivElement>(null),
    heading = useRef<HTMLDivElement>(null),
    picker = useRef<HTMLInputElement>(null)
  // CodeMirror calls back long after a render, so it always asks for the last props.
  const latest = useRef(props)
  const current = useCallback(() => latest.current, [])
  const mounted = useRef<MountedEditor>(null!)
  const view = useCallback(() => mounted.current.view, [])
  const [templates] = useState(() => templateCommands(current))
  const [offer] = useState(() => document.createElement('div'))
  const [scroller, setScroller] = useState<HTMLElement>()
  const [picture, setPicture] = useState<{ host: HTMLElement; ask?: Ask }>()
  const [emojiPicker, setEmojiPicker] = useState<{ pos: number; query: string }>()
  const pickFiles = useCallback((types = '') => {
    picker.current!.accept = types
    picker.current!.click()
  }, [])
  // Both the insert menu and "/" commands add blocks; those with a file need this component.
  const insert = useCallback(
    (view: EditorView, kind: BlockKind, query = '') => {
      if (kind === 'file') pickFiles()
      else if (kind === 'pictures') pickFiles(pictureTypes)
      else if (kind === 'emoji') setEmojiPicker({ pos: view.state.selection.main.head, query })
      else if (kind === 'image' || kind === 'generate' || kind === 'linked') {
        const host = showImage(view)
        if (host) setPicture({ host, ask: kind === 'image' ? undefined : kind })
      } else if (kind === 'voice') startRecorder(view, current())
      else if (kind === 'canvas') void insertCanvas(view, current())
      else if (kind === 'sheet') void insertSheet(view, current())
      else if (kind === 'table') openTable(view, insertBlock(view, kind)!, newTable, current().source)
      else insertBlock(view, kind)
    },
    [current, pickFiles],
  )
  const mount = useEffectEvent(() =>
    mountEditor({
      host: host.current!,
      spacer: spacer.current!,
      offer,
      props: current,
      recent: props.recent,
      insert,
      templates,
    }),
  )
  useLayoutEffect(() => {
    const editor = mount()
    mounted.current = editor
    setScroller(editor.view.scrollDOM)
    return () => editor.destroy()
  }, [])
  useLayoutEffect(() => {
    const root = host.current!.closest<HTMLElement>('.folio-editor')!
    return fileDrop(root, mounted.current.files)
  }, [])
  // Source mode has margins of its own.
  useLayoutEffect(
    () => (scroller ? followPageSize(view(), heading.current!) : undefined),
    [scroller, source, view],
  )
  useLayoutEffect(() => {
    const before = latest.current
    latest.current = { ...props, entries: knownFiles(view(), before, props) }
    updateEditor(view(), before, latest.current)
  }, [props, view])
  useImperativeHandle(props.ref, () => editorHandle(mounted.current, current, insert), [current, insert])
  const classes = [
    'folio-editor folio-text',
    source ? 'is-source' : 'is-live',
    !props.comments && 'no-comments',
    props.invisibles && 'show-invisibles',
  ]
  return (
    // Its title and the fields of its blocks are for the browser.
    <div
      className={classes.filter(Boolean).join(' ')}
      spellCheck={props.spelling === 'off' ? false : undefined}
    >
      <input
        ref={picker}
        type="file"
        hidden
        multiple
        onChange={(event) => {
          const { files } = event.target
          if (files?.length) mounted.current.attach(Array.from(files))
          event.target.value = ''
        }}
      />
      <EditorMenu props={props} host={host} view={view} attach={() => pickFiles()} />
      {scroller &&
        createPortal(
          <div className="folio-editor-heading" ref={heading}>
            {props.title}
          </div>,
          scroller,
        )}
      {!keepsBlanks(doc.path) &&
        !isProject(doc) &&
        emptyPage(doc.text) &&
        createPortal(
          <TemplateOffer props={props} pick={(entry) => void templates.insert(view(), entry)} />,
          offer,
        )}
      {picture &&
        createPortal(
          <ImageSlot
            view={view()}
            ask={picture.ask}
            model={props.imageModel}
            attach={props.onFiles}
            paint={props.onPaint}
            close={() => setPicture(undefined)}
          />,
          picture.host,
        )}
      {emojiPicker && (
        <EmojiPopover
          view={view()}
          pos={emojiPicker.pos}
          initialQuery={emojiPicker.query}
          skinTone={props.skinTone}
          suggest={props.suggestEmoji}
          close={() => setEmojiPicker(undefined)}
        />
      )}
      {scroller && props.voice && <RecorderSlot voice={props.voice} note={doc.id} view={view} />}
      <div className="folio-editor-clearance" ref={spacer} aria-hidden="true" />
    </div>
  )
}
