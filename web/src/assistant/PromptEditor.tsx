import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { Compartment, EditorState, StateEffect, StateField, type Range } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  placeholder,
  ViewPlugin,
  WidgetType,
  type ViewUpdate,
} from '@codemirror/view'
import { Bold, Italic, Link } from 'lucide-react'
import { formatKeys, formatSelection, formatTitle } from '../editor/format'
import { markdownSupport } from '../editor/markdown'
import type { Format, Passage } from '../types'
import { codeAt } from './context'
import { TextMenu } from './TextMenu'

// Decorate text, never interpret HTML or load images from an unsent prompt.
const marks: Record<string, Decoration> = {
  StrongEmphasis: Decoration.mark({ tagName: 'strong' }),
  Emphasis: Decoration.mark({ tagName: 'em' }),
  Strikethrough: Decoration.mark({ tagName: 's' }),
  Underline: Decoration.mark({ tagName: 'u' }),
  InlineCode: Decoration.mark({ tagName: 'code' }),
  Link: Decoration.mark({ class: 'ai-link' }),
  Highlight: Decoration.mark({ tagName: 'mark' }),
}
const source = Decoration.mark({ class: 'ai-syntax' })
const hidden = Decoration.replace({})
const fence = Decoration.line({ class: 'ai-code-line' })

function decorate(view: EditorView) {
  const { state, viewport } = view
  const { from, to } = state.selection.main
  const spans: Range<Decoration>[] = []
  syntaxTree(state).iterate({
    ...viewport,
    enter(node) {
      const start = node.from,
        end = node.to
      if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
        const first = state.doc.lineAt(Math.max(start, viewport.from)).number
        const last = state.doc.lineAt(Math.min(end, viewport.to)).number
        for (let i = first; i <= last; i++) spans.push(fence.range(state.doc.line(i).from))
      } else if (node.name.startsWith('ATXHeading')) {
        spans.push(
          Decoration.line({ class: `ai-heading ai-h${node.name.at(-1)}` }).range(
            state.doc.lineAt(start).from,
          ),
        )
      } else if (node.name === 'Blockquote') {
        spans.push(Decoration.mark({ class: 'ai-blockquote' }).range(start, end))
      } else if (marks[node.name]) {
        spans.push(marks[node.name].range(start, end))
      } else if (/^(?:Emphasis|Strikethrough|Highlight|Underline|Code|Header|Link)Mark$/.test(node.name)) {
        const parent = node.node.parent!
        // Leave the delimiters editable at the caret and reveal link targets on edit.
        const editing = parent.from < to && from < parent.to
        const block = parent.name === 'FencedCode' || parent.name === 'FrameCode'
        spans.push((editing || block ? source : hidden).range(start, end))
      } else if (node.name === 'URL' && node.node.parent?.name === 'Link') {
        const parent = node.node.parent
        spans.push((parent.from < to && from < parent.to ? source : hidden).range(start, end))
      }
    },
  })
  return Decoration.set(spans, true)
}

const richText = ViewPlugin.fromClass(
  class {
    decorations
    constructor(view: EditorView) {
      this.decorations = decorate(view)
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.decorations = decorate(update.view)
    }
  },
  { decorations: (plugin) => plugin.decorations },
)

const common = [
  history(),
  EditorView.lineWrapping,
  keymap.of([...historyKeymap, ...defaultKeymap]),
  EditorView.contentAttributes.of({
    'aria-label': 'Page prompt',
    'aria-autocomplete': 'list',
    spellcheck: 'true',
  }),
]
const bindings = new Compartment()
const writable = new Compartment()
// The underlying draft still contains the complete vault path, including
// spaces. Display the attachment as a single deletable unit.
class FileMention extends WidgetType {
  constructor(readonly path: string) {
    super()
  }
  eq(other: FileMention) {
    return this.path === other.path
  }
  toDOM() {
    const button = document.createElement('button')
    button.className = 'ai-mention'
    button.type = 'button'
    button.dataset.preview = this.path
    button.setAttribute('aria-label', 'Show path for ' + this.path)
    button.textContent = '@' + this.path.split('/').at(-1)
    return button
  }
}

const markPassages = StateEffect.define<{ from: number; to: number; passage: Passage }[]>()
const passageMarks = StateField.define({
  create: () => Decoration.none,
  update(previous, tr) {
    for (const effect of tr.effects)
      if (effect.is(markPassages))
        return Decoration.set(
          effect.value.map(({ from, to, passage }) =>
            Decoration.mark({
              class: 'ai-passage',
              attributes: {
                'data-preview': passage.quote.slice(0, 500),
                'data-passage': String(passage.id),
                spellcheck: 'false',
              },
            }).range(from, to),
          ),
        )
    return tr.docChanged ? Decoration.none : previous
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
})
type Mention = { from: number; to: number; entry: { path: string } }
const markFiles = StateEffect.define<Mention[]>()
const files = StateField.define({
  create: () => Decoration.none,
  update(previous, tr) {
    for (const effect of tr.effects) {
      if (effect.is(markFiles))
        return Decoration.set(
          effect.value.map(({ from, to, entry }) =>
            Decoration.replace({ widget: new FileMention(entry.path) }).range(from, to),
          ),
        )
    }
    return tr.docChanged ? Decoration.none : previous
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
})
// The same unsent draft may move between floating and docked React subtrees.
const saved = new WeakMap<object, EditorState>()

type Props = {
  input: RefObject<HTMLElement | null>
  view: RefObject<EditorView | null>
  prompt: { text: string }
  passages: { from: number; to: number; passage: Passage }[]
  mentions: Mention[]
  query?: string
  hint?: string
  pending: boolean
  locked: boolean
  focused: boolean
  list?: string
  active?: string
  command: (query: string) => void
  change: (value: string, state: EditorState, changed: boolean) => void
  onMenu: (open: boolean) => void
}

export function PromptEditor(props: Props) {
  const { input, view, prompt, pending, locked, hint, focused, list, active } = props
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const draft = useRef<EditorState | null>(null)
  const mode = useRef<string | undefined>(undefined)
  const text = useRef(prompt.text)
  const [selection, select] = useState<EditorState['selection']['main'] | null>(null)
  useLayoutEffect(() => {
    latest.current = props
  })

  function createDraft() {
    const state =
      saved.get(prompt) ??
      EditorState.create({
        doc: prompt.text,
        selection: { anchor: prompt.text.length },
        extensions: [
          markdownSupport,
          richText,
          files,
          passageMarks,
          formatKeys,
          ...common,
          placeholder('Work with this page'),
          bindings.of([]),
          writable.of([]),
        ],
      })
    return state.update({
      effects: bindings.reconfigure(
        EditorView.inputHandler.of((editor, from, _, insert) => {
          if (
            !/^\/[a-z]*$/i.test(insert) ||
            (from > 0 && !/\s/.test(editor.state.sliceDoc(from - 1, from))) ||
            codeAt(syntaxTree(editor.state), from)
          )
            return false
          latest.current.command(insert)
          return true
        }),
      ),
    }).state
  }

  useLayoutEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: createDraft(),
      dispatchTransactions(transactions, editor) {
        editor.update(transactions)
        const changed = transactions.some((tr) => tr.docChanged)
        if (!changed && !transactions.some((tr) => tr.selection)) return
        const { state } = editor
        if (!mode.current) {
          select(state.selection.main.empty ? null : state.selection.main)
          if (changed) text.current = state.doc.toString()
        }
        if (!latest.current.pending)
          latest.current.change(mode.current ? state.doc.toString() : text.current, state, changed)
      },
    })
    view.current = editor
    input.current = editor.contentDOM
    return () => {
      const state = draft.current ?? editor.state
      if (state.doc.length)
        saved.set(latest.current.prompt, state.update({ effects: bindings.reconfigure([]) }).state)
      editor.destroy()
      input.current = view.current = draft.current = null
      mode.current = undefined
    }
  }, [input, view])

  // Commands have independent selection and undo history. Switching modes never
  // inserts a slash or an intermediate query into the book's Markdown draft.
  useLayoutEffect(() => {
    const editor = view.current!
    const next = pending ? 'pending' : hint
    const replaced = prompt.text !== text.current
    if (replaced || mode.current !== next || (hint && props.query !== editor.state.doc.toString())) {
      const state = replaced ? createDraft() : (draft.current ?? editor.state)
      text.current = prompt.text
      draft.current = next ? state : null
      mode.current = next
      const query = props.query ?? ''
      editor.setState(
        next
          ? EditorState.create({
              doc: query,
              selection: { anchor: query.length },
              extensions: [
                ...common,
                placeholder(hint ?? 'Work with this page'),
                EditorState.readOnly.of(pending),
              ],
            })
          : state,
      )
      select(next || state.selection.main.empty ? null : state.selection.main)
    }
    if (!next && editor.state.readOnly !== locked) {
      editor.dispatch({ effects: writable.reconfigure(EditorState.readOnly.of(locked)) })
    }
    const area = editor.contentDOM
    if (list) area.setAttribute('aria-controls', list)
    else area.removeAttribute('aria-controls')
    if (active) area.setAttribute('aria-activedescendant', active)
    else area.removeAttribute('aria-activedescendant')
  }, [hint, pending, locked, prompt.text, props.query, view, list, active])
  useLayoutEffect(() => {
    if (hint || pending) return
    const editor = view.current!
    if (
      props.mentions.length ||
      props.passages.length ||
      editor.state.field(files).size ||
      editor.state.field(passageMarks).size
    )
      editor.dispatch({ effects: [markFiles.of(props.mentions), markPassages.of(props.passages)] })
  }, [view, props.mentions, props.passages, hint, pending])

  return (
    <div className="ai-prompt-field">
      <div className="ai-input" ref={host} />
      {focused && !locked && !hint && selection && (
        <SelectionTools view={view.current!} selection={selection} onMenu={props.onMenu} />
      )}
    </div>
  )
}

function SelectionTools({
  view,
  selection,
  onMenu,
}: {
  view: EditorView
  selection: EditorState['selection']['main']
  onMenu: Props['onMenu']
}) {
  const [point, place] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    place(null)
    const field = view.dom.closest<HTMLElement>('.ai-controls')!
    function position() {
      const rect = view.coordsAtPos(selection.head)
      const box = field.getBoundingClientRect()
      if (!rect || rect.top > box.bottom || rect.bottom < box.top) return place(null)
      place({ left: rect.left - box.left, top: (rect.top > 50 ? rect.top - 45 : rect.bottom + 6) - box.top })
    }
    const observer = new ResizeObserver(position)
    const timer = window.setTimeout(() => {
      observer.observe(field)
      view.scrollDOM.addEventListener('scroll', position)
    }, 150)
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      view.scrollDOM.removeEventListener('scroll', position)
    }
  }, [selection, view])
  if (!point) return null
  function format(kind: Format) {
    view.dispatch(formatSelection(view.state, kind))
    view.focus()
  }
  return (
    <div
      className="ai-toolbar row"
      role="group"
      aria-label="Prompt formatting"
      style={{ top: point.top, left: `clamp(min(50%, 88px), ${point.left}px, max(50%, 100% - 88px))` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <TextMenu editor={{ current: { format } }} onOpenChange={onMenu} />
      <span className="ai-divider" />
      <button title={formatTitle('link', 'Link')} aria-label="Link" onClick={() => format('link')}>
        <Link size={16} />
      </button>
      <button title={formatTitle('bold', 'Bold')} aria-label="Bold" onClick={() => format('bold')}>
        <Bold size={16} />
      </button>
      <button title={formatTitle('italic', 'Italic')} aria-label="Italic" onClick={() => format('italic')}>
        <Italic size={16} />
      </button>
    </div>
  )
}
