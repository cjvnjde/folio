import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { Compartment, EditorState, type SelectionRange, type Transaction } from '@codemirror/state'
import { EditorView, placeholder } from '@codemirror/view'
import { blankClicks, filling } from '../../editor/insert/blanks'
import { messageText, type MessageProps } from '../../editor/message'
import { baseKeys, lineCommands } from '../../editor/parts/commandKeys'
import { redraw } from '../../editor/text/reveal'
import { followContext } from '../../editor/typing/composition'
import { withFormatting } from '../../editor/typing/conversion'
import type { ChatLink } from '../../chats/links'
import { blankAt } from '../../markdown/blank'
import { markdownSupport } from '../../markdown/grammar'
import { spellchecked, useTouch } from '../../ui/typing'
import { codeAt } from '../message/codeAt'
import {
  hasReferences,
  references,
  setReferences,
  type FileMention,
  type PartMention,
  type ServerMention,
  type SkillMention,
} from './promptDecorations'
import { PromptToolbar } from './PromptToolbar'

const common = [
  history(),
  EditorView.lineWrapping,
  lineCommands,
  baseKeys(historyKeymap, defaultKeymap),
  EditorView.contentAttributes.of(() => ({
    'aria-autocomplete': 'list',
    spellcheck: String(spellchecked()),
  })),
]
// What belongs to the field that is on the page, and not to the text in it.
const bindings = new Compartment()
const writable = new Compartment()
const hints = new Compartment()

/** The selected text, unless it is a blank that is about to be filled in. */
function selected({ doc, selection: { main } }: EditorState) {
  if (main.empty || blankAt(doc.sliceString(main.from, main.to), 0)?.[0].length === main.to - main.from)
    return null
  return main
}

interface Props {
  id: string
  /** What a screen reader calls the field. */
  label: string
  /** Where each field leaves its cursor and undo history. */
  states: Map<string, EditorState>
  input: RefObject<HTMLElement | null>
  view: RefObject<EditorView | null>
  text: string
  /** The page and the app around the field. */
  around: MessageProps
  mentions: FileMention[]
  labels: PartMention[]
  chats: ChatLink[]
  servers: ServerMention[]
  skills: SkillMention[]
  /** What to find in a list, typed here in place of the prompt. `hint` says which list. */
  query?: string
  hint?: string
  /** What the empty field says. */
  empty: string
  locked: boolean
  focused: boolean
  /** The IDs of the open list and its marked option. */
  list?: string
  active?: string
  /** A "/" was typed where a word can start. */
  command: (query: string) => void
  /** The text or the cursor changed, in the prompt or in the query. */
  change: (value: string, state: EditorState, changed: boolean) => void
  onMenu?: (open: boolean) => void
}

/** The text field of a message to the assistant or a comment. */
export function PromptEditor({
  id,
  label,
  states,
  input,
  view,
  text,
  around,
  mentions,
  labels,
  chats,
  servers,
  skills,
  query = '',
  hint,
  empty,
  locked,
  focused,
  list,
  active,
  command,
  change,
  onMenu,
}: Props) {
  const host = useRef<HTMLDivElement>(null)
  // The prompt while the field shows a query.
  const draft = useRef<EditorState | null>(null)
  const mode = useRef<string | undefined>(undefined)
  // The text that the field has, to tell when it is replaced from outside.
  const shown = useRef(text)
  const [selection, select] = useState<SelectionRange | null>(null)
  const touch = useTouch()
  const page = useRef(around)

  const slash = useEffectEvent((editor: EditorView, from: number, insert: string) => {
    const { state } = editor
    if (!/^\/[a-z]*$/i.test(insert)) return false
    if ((from > 0 && !/\s/.test(state.sliceDoc(from - 1, from))) || codeAt(syntaxTree(state), from))
      return false
    command(insert)
    return true
  })
  const createDraft = useEffectEvent(() => {
    const kept = states.get(id)
    states.delete(id)
    const state =
      (kept?.doc.toString() === text && kept) ||
      EditorState.create({
        doc: text,
        selection: { anchor: text.length },
        extensions: [
          markdownSupport,
          references,
          filling,
          blankClicks,
          ...common,
          hints.of([]),
          bindings.of([]),
          writable.of([]),
        ],
      })
    const commands = EditorView.inputHandler.of((editor, from, _, insert) => slash(editor, from, insert))
    const formatted = messageText(() => page.current)
    return state.update({ effects: bindings.reconfigure([commands, formatted]) }).state
  })
  const updated = useEffectEvent((state: EditorState, transactions: readonly Transaction[]) => {
    const changed = transactions.some((tr) => tr.docChanged)
    if (!changed && !transactions.some((tr) => tr.selection)) return
    if (!mode.current) {
      select(selected(state))
      if (changed) shown.current = state.doc.toString()
    }
    change(mode.current ? state.doc.toString() : shown.current, state, changed)
  })

  useLayoutEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: createDraft(),
      dispatchTransactions(typed, editor) {
        const transactions = withFormatting(typed)
        editor.update(transactions)
        updated(editor.state, transactions)
      },
    })
    followContext(editor)
    view.current = editor
    input.current = editor.contentDOM
    return () => {
      const state = draft.current ?? editor.state
      if (state.doc.length) states.set(id, state.update({ effects: bindings.reconfigure([]) }).state)
      editor.destroy()
      input.current = view.current = draft.current = null
      mode.current = undefined
    }
  }, [input, view, states, id])

  // Commands have independent selection and undo history. Switching modes never
  // inserts a slash or an intermediate query into the book's Markdown draft.
  useLayoutEffect(() => {
    const editor = view.current!
    const replaced = text !== shown.current
    if (replaced || mode.current !== hint || (hint && query !== editor.state.doc.toString())) {
      const state = replaced ? createDraft() : (draft.current ?? editor.state)
      shown.current = text
      draft.current = hint ? state : null
      mode.current = hint
      editor.setState(
        hint
          ? EditorState.create({
              doc: query,
              selection: { anchor: query.length },
              extensions: [...common, placeholder(hint)],
            })
          : state,
      )
      select(hint ? null : selected(state))
    }
    if (!hint && editor.state.readOnly !== locked) {
      editor.dispatch({ effects: writable.reconfigure(EditorState.readOnly.of(locked)) })
    }
    const area = editor.contentDOM
    area.setAttribute('aria-label', label)
    if (list) area.setAttribute('aria-controls', list)
    else area.removeAttribute('aria-controls')
    if (active) area.setAttribute('aria-activedescendant', active)
    else area.removeAttribute('aria-activedescendant')
  }, [hint, locked, text, query, view, label, list, active])
  useLayoutEffect(() => {
    if (hint) return
    const editor = view.current!
    const named = { files: mentions, parts: labels, chats, servers, skills }
    if (Object.values(named).some((list) => list.length) || hasReferences(editor.state))
      editor.dispatch({ effects: setReferences(named) })
  }, [view, mentions, labels, chats, servers, skills, hint])
  useLayoutEffect(() => {
    page.current = around
    view.current!.dispatch({ effects: redraw.of(null) })
  }, [view, around])
  const cleared = !text
  useLayoutEffect(() => {
    if (!hint) view.current!.dispatch({ effects: hints.reconfigure(placeholder(empty)) })
  }, [view, id, empty, hint, cleared])

  return (
    <div className="ai-prompt-field">
      <div className="ai-input folio-text is-live" ref={host} />
      {/* On touch it would cover the selection handles. */}
      {focused && !touch && !locked && !hint && selection && (
        <PromptToolbar view={view.current!} selection={selection} onMenu={onMenu} />
      )}
    </div>
  )
}
