import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands'
import { indentUnit, syntaxHighlighting } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import {
  Compartment,
  EditorState,
  Prec,
  Transaction,
  type Annotation,
  type Extension,
} from '@codemirror/state'
import { drawSelection, EditorView, lineNumbers, type Command, type PanelConstructor } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { spellchecked } from '../../ui/typing'
import type { OpenedAsset, Vault } from '../../sync/types'
import { basename } from '../../vault/paths'
import { buffer, BufferText, changesBetween, exact } from '../text/buffer'
import { languageOf } from './codeText'
import { holdBottomSpace } from '../parts/bottomHold'
import { baseKeys, commandKeys, findCommands, lineCommands } from '../parts/commandKeys'
import { findPanel } from '../parts/FindPanel'
import { Opening } from '../parts/Opening'
import { loadedVim } from '../typing/vim'
import '../editor.css'

/** What can be asked of a text that is open. */
export interface OpenText {
  view: EditorView
  close: OpenedAsset['close']
  /** Makes a change that comes from elsewhere, but can be undone here. */
  change: (edit: (text: string) => string) => void
}

interface Props {
  entry: Entry
  openAsset: Vault['openAsset']
  dark: boolean
  vimMode: boolean
  onSave: () => void
  onError: (message: string) => void
  onOpen?: (text: OpenText) => void
  onChange?: (view: EditorView) => void
  /** A search that is not in the editor itself, but around it. */
  finder?: { open: Command; panel: PanelConstructor }
  /** What marks something in it. */
  marks?: Extension
}

const theme = new Compartment()
const byName = new Compartment()

type Language = Awaited<ReturnType<typeof languageOf>>

// What the name of a file decides.
const forName = (name: string, language: Language) => [
  EditorView.contentAttributes.of(() => ({
    'aria-label': name,
    spellcheck: String(!language && spellchecked()),
  })),
  language ?? [],
]

/** The text of a file, to read and change it. It looks like a note does in Source. */
export function FileText({
  entry,
  openAsset,
  dark,
  vimMode,
  onSave,
  onError,
  onOpen,
  onChange,
  finder,
  marks = [],
}: Props) {
  const { id, path } = entry
  const name = basename(path)
  const host = useRef<HTMLDivElement>(null)
  const shown = useRef<EditorView>(undefined)
  const [missing, setMissing] = useState<{ problem?: string } | undefined>({})
  const save = useEffectEvent(() => onSave())
  const isOpen = useEffectEvent((text: OpenText) => onOpen?.(text))
  const isChanged = useEffectEvent((view: EditorView) => onChange?.(view))
  const report = useEffectEvent((error: unknown) => onError(errorMessage(error)))

  const findLanguage = useEffectEvent(() => languageOf(name))
  const mount = useEffectEvent((file: OpenedAsset, language: Language) => {
    const vim = vimMode ? loadedVim() : undefined
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: file.text,
        extensions: [
          buffer.init(() => new BufferText(file.text)),
          history(),
          vim ? [Prec.highest(vim.vim({ status: true })), drawSelection()] : [],
          EditorView.lineWrapping,
          lineNumbers(),
          indentUnit.of('  '),
          theme.of(EditorView.darkTheme.of(dark)),
          byName.of(forName(name, language)),
          syntaxHighlighting(classHighlighter),
          search({ top: true, literal: true, createPanel: finder?.panel ?? findPanel('Find in file') }),
          finder ? commandKeys({ find: finder.open }) : [],
          marks,
          findCommands,
          lineCommands,
          baseKeys([indentWithTab], searchKeymap, defaultKeymap, historyKeymap),
          EditorView.updateListener.of(({ docChanged, transactions, view }) => {
            if (!docChanged) return
            if (!transactions.some((tr) => tr.annotation(Transaction.remote))) file.changed()
            isChanged(view)
          }),
        ],
      }),
    })
    const cm = vim?.getCM(view)
    if (cm) cm.save = () => save()
    return view
  })

  useEffect(() => {
    let view: EditorView | undefined
    let release: (() => void) | undefined
    let left = false
    async function open() {
      const language = await findLanguage()
      if (left) return
      const read = () => view!.state.field(buffer).text
      const show = (text: string, ...annotations: Annotation<unknown>[]) =>
        view!.dispatch({
          changes: changesBetween(read(), text),
          annotations,
          effects: exact.of(new BufferText(text)),
        })
      const file = await openAsset(id, {
        read,
        // Another device or tab changed it.
        show: (text) => show(text, Transaction.remote.of(true), Transaction.addToHistory.of(false)),
      })
      if (left) return file
      shown.current = view = mount(file, language)
      release = holdBottomSpace(view.scrollDOM, view.contentDOM, () => view?.requestMeasure())
      setMissing(undefined)
      isOpen({
        view,
        close: file.close,
        change: (edit) => show(edit(read()), isolateHistory.of('full')),
      })
      return file
    }
    const opened = open()
    opened.catch((error: unknown) => left || setMissing({ problem: errorMessage(error) }))
    return () => {
      left = true
      shown.current = undefined
      release?.()
      view?.destroy()
      setMissing({})
      opened.then((file) => file?.close()).catch((error: unknown) => view && report(error))
    }
  }, [id, openAsset])

  // A file with another name is still the same text, with its caret and its steps to undo.
  useEffect(() => {
    let left = false
    void languageOf(name).then((language) => {
      if (!left) shown.current?.dispatch({ effects: byName.reconfigure(forName(name, language)) })
    })
    return () => {
      left = true
    }
  }, [name])

  useEffect(() => {
    shown.current?.dispatch({ effects: theme.reconfigure(EditorView.darkTheme.of(dark)) })
  }, [dark])

  return (
    <div className="folio-editor folio-text is-source is-file">
      <div className="folio-editor-host" ref={host} />
      {missing && <Opening {...missing} />}
    </div>
  )
}
