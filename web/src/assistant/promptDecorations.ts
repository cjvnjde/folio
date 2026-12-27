import { syntaxTree } from '@codemirror/language'
import { StateEffect, StateField, type EditorState, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view'
import type { Passage, ServerInfo } from '../api'
import { BlankWidget } from '../editor/insert/blanks'
import { blankAt } from '../markdown/blank'
import { linkUrl } from '../markdown/nodes'
import { partButton } from './parts'

// How the Markdown of an unsent prompt looks in its field.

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
      } else if (node.name === 'Blank') {
        const selected = from === start && to === end
        const words = blankAt(state.sliceDoc(start, end), 0)![1]
        // Its braces show only while the cursor is between them.
        spans.push(
          selected || from >= end || to <= start
            ? Decoration.replace({ widget: new BlankWidget(words, selected) }).range(start, end)
            : Decoration.mark({ class: 'folio-field' }).range(start, end),
        )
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
        if (linkUrl(parent)?.from !== start) return
        spans.push((parent.from < to && from < parent.to ? source : hidden).range(start, end))
      }
    },
  })
  return Decoration.set(spans, true)
}

/** Shows Markdown with its style, and its markers only at the cursor. */
export const richText = ViewPlugin.fromClass(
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

// The underlying draft still contains the complete vault path, including
// spaces. Display the attachment as a single deletable unit.
class FileWidget extends WidgetType {
  constructor(readonly path: string) {
    super()
  }
  override eq(other: FileWidget) {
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

/** The label of a part. The draft has it as "@quote:2". */
class PartWidget extends WidgetType {
  constructor(readonly part: Passage) {
    super()
  }
  override eq(other: PartWidget) {
    return this.part === other.part
  }
  toDOM() {
    return partButton(this.part)
  }
}

interface Place {
  from: number
  to: number
}
export type FileMention = Place & { entry: { path: string } }
export type PartMention = Place & { passage: Passage }
export type ServerMention = Place & { server: ServerInfo }

// Marks for what the prompt refers to. Prompt finds these places in the text
// and sets them after each edit, which removes the old ones.
function referenceMarks<T extends Place>(decoration: (item: T) => Decoration) {
  const set = StateEffect.define<T[]>()
  const field = StateField.define({
    create: () => Decoration.none,
    update(previous, tr) {
      for (const effect of tr.effects)
        if (effect.is(set))
          return Decoration.set(effect.value.map((item) => decoration(item).range(item.from, item.to)))
      return tr.docChanged ? Decoration.none : previous
    },
    provide: (field) => [
      EditorView.decorations.from(field),
      EditorView.atomicRanges.of((view) => view.state.field(field)),
    ],
  })
  return { set, field }
}

const files = referenceMarks<FileMention>(({ entry }) =>
  Decoration.replace({ widget: new FileWidget(entry.path) }),
)
const parts = referenceMarks<PartMention>(({ passage }) =>
  Decoration.replace({ widget: new PartWidget(passage) }),
)
const servers = referenceMarks<ServerMention>(({ server }) =>
  Decoration.mark({
    class: 'ai-server',
    attributes: { 'data-preview': `MCP server ${server.host}`, spellcheck: 'false' },
  }),
)

/** Shows files, parts and servers as units that are moved over and deleted whole. */
export const references = [files.field, parts.field, servers.field]
export const hasReferences = (state: EditorState) => references.some((field) => state.field(field).size > 0)
export const setReferences = (mentions: FileMention[], labels: PartMention[], named: ServerMention[]) => [
  files.set.of(mentions),
  parts.set.of(labels),
  servers.set.of(named),
]
