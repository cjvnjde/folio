import { useEffect, useEffectEvent, useRef } from 'react'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { indentUnit, syntaxHighlighting } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state'
import { drawSelection, EditorView, keymap, lineNumbers } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { spellchecked } from '../../ui/typing'
import type { OpenedAsset, Vault } from '../../sync/types'
import { basename } from '../../vault/paths'
import { showError } from '../parts/blockTools'
import { buffer, BufferText, changesBetween, exact } from '../text/buffer'
import { languageOf } from './codeText'
import { findPanel } from '../parts/FindPanel'
import { loadedVim } from '../typing/vim'
import '../editor.css'

interface Props {
  entry: Entry
  openAsset: Vault['openAsset']
  dark: boolean
  vimMode: boolean
  onSave: () => void
  onError: (message: string) => void
}

const theme = new Compartment()

/** The text of a file, to read and change it. It looks like a note does in Source. */
export function FileText({ entry, openAsset, dark, vimMode, onSave, onError }: Props) {
  const { id, path } = entry
  const name = basename(path)
  const host = useRef<HTMLDivElement>(null)
  const shown = useRef<EditorView>(undefined)
  const save = useEffectEvent(() => onSave())
  const report = useEffectEvent((error: unknown) => onError(errorMessage(error)))

  const mount = useEffectEvent((file: OpenedAsset, language: Awaited<ReturnType<typeof languageOf>>) => {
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
          EditorView.contentAttributes.of(() => ({
            'aria-label': name,
            spellcheck: String(!language && spellchecked()),
          })),
          language ?? [],
          syntaxHighlighting(classHighlighter),
          search({ top: true, literal: true, createPanel: findPanel }),
          keymap.of([indentWithTab, ...searchKeymap, ...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of(({ docChanged, transactions }) => {
            if (docChanged && !transactions.some((tr) => tr.annotation(Transaction.remote))) file.changed()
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
    let left = false
    async function open() {
      const language = await languageOf(name)
      if (left) return
      const file = await openAsset(id, {
        read: () => view!.state.field(buffer).text,
        // Another device or tab changed it.
        show(text) {
          const source = view!.state.field(buffer).text
          view!.dispatch({
            changes: changesBetween(source, text),
            annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
            effects: exact.of(new BufferText(text)),
          })
        },
      })
      if (!left) shown.current = view = mount(file, language)
      return file
    }
    const opened = open()
    opened.catch((error: unknown) => left || showError(host.current!, error))
    return () => {
      left = true
      shown.current = undefined
      view?.destroy()
      opened.then((file) => file?.close()).catch((error: unknown) => view && report(error))
    }
  }, [id, name, openAsset])

  useEffect(() => {
    shown.current?.dispatch({ effects: theme.reconfigure(EditorView.darkTheme.of(dark)) })
  }, [dark])

  return (
    <div className="folio-editor is-source is-file">
      <div className="folio-editor-host" ref={host} />
    </div>
  )
}
