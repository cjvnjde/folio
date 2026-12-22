import { pickedCompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete'
import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { BlockKind } from '../types'
import { currentBlock, formatSelection, formatting, type TextBlock } from './format'
import { insertBlock } from './insert'

type Action = TextBlock | BlockKind | 'divider'

interface Command {
  label: string
  action: Action
  icon: string
  section: 'Text' | 'Insert'
  // The Markdown that makes the same block, shown beside the name.
  detail?: string
  aliases?: string
}

const commands: Command[] = [
  { label: 'Text', action: 'text', icon: 'T', section: 'Text', aliases: 'paragraph plain normal body' },
  { label: 'Heading 1', action: 'h1', icon: 'H1', section: 'Text', detail: '#', aliases: 'title h1 header' },
  { label: 'Heading 2', action: 'h2', icon: 'H2', section: 'Text', detail: '##', aliases: 'subtitle h2 header' },
  { label: 'Heading 3', action: 'h3', icon: 'H3', section: 'Text', detail: '###', aliases: 'h3 header' },
  { label: 'Bulleted list', action: 'bullet', icon: '•', section: 'Text', detail: '-', aliases: 'ul unordered' },
  { label: 'Numbered list', action: 'number', icon: '1.', section: 'Text', detail: '1.', aliases: 'ol ordered' },
  { label: 'Checklist', action: 'task', icon: '☐', section: 'Text', detail: '[ ]', aliases: 'todo to-do task check' },
  { label: 'Quote', action: 'quote', icon: '❝', section: 'Text', detail: '>', aliases: 'blockquote citation' },
  { label: 'Divider', action: 'divider', icon: '—', section: 'Insert', detail: '---', aliases: 'hr rule line separator' },
  { label: 'Collapsible', action: 'details', icon: '▸', section: 'Insert', aliases: 'expand toggle details fold accordion spoiler' },
  { label: 'Table', action: 'table', icon: '▦', section: 'Insert', aliases: 'grid columns rows' },
  { label: 'Image', action: 'image', icon: '▣', section: 'Insert', aliases: 'picture photo media generate' },
  { label: 'Inline code', action: 'inlineCode', icon: '‹›', section: 'Insert', detail: '`', aliases: 'monospace' },
  { label: 'Code block', action: 'code', icon: '{}', section: 'Insert', detail: '```', aliases: 'snippet pre' },
  { label: 'Diagram', action: 'diagram', icon: '⇄', section: 'Insert', aliases: 'mermaid flowchart chart' },
  { label: 'Equation', action: 'equation', icon: 'x²', section: 'Insert', detail: '$', aliases: 'math formula latex inline' },
  { label: 'Equation block', action: 'math', icon: '∑', section: 'Insert', detail: '$$', aliases: 'math formula latex display' },
  { label: 'Live chart', action: 'chart', icon: '▥', section: 'Insert', aliases: 'graph plot data' },
  { label: 'Dynamic view', action: 'view', icon: '☰', section: 'Insert', aliases: 'query database list notes' },
  { label: 'HTML preview', action: 'html', icon: '</>', section: 'Insert', aliases: 'embed web page' },
  { label: 'Attach files', action: 'file', icon: '⎘', section: 'Insert', aliases: 'upload attachment pdf' },
]

// Sections sort by name unless ranked.
const sections = { Text: { name: 'Text', rank: 0 }, Insert: { name: 'Insert', rank: 1 } }
const blocks = new Set<Action>(['text', 'h1', 'h2', 'h3', 'bullet', 'number', 'task', 'quote'])
// These go into the line's own text.
const inline = new Set<Action>(['equation', 'inlineCode'])
const excluded =
  /^(?:InlineCode|FencedCode|CodeBlock|FrameBlock|FrameCode|Frontmatter|Comment|CommentBlock|NoteComment|HTMLBlock|HTMLTag|Link|Image|URL|Autolink|Wiki|WikiEmbed|InlineMath|DisplayMath|Table)$/

// How well a query names a command: whole-word prefixes of the name rank
// first, then of an alias, then letters in order (such as "nl").
export function rank(command: Pick<Command, 'label' | 'aliases'>, query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return 1
  const label = command.label.toLowerCase()
  const words = label.split(/\s+/)
  if (label.startsWith(q)) return 5
  if (words.some((word) => word.startsWith(q))) return 4
  const aliases = (command.aliases ?? '').split(/\s+/)
  if (aliases.some((alias) => alias.startsWith(q))) return 3
  if (label.replace(/\s+/g, '').includes(q.replace(/\s+/g, ''))) return 2
  let at = 0
  for (const char of q.replace(/\s+/g, '')) {
    at = label.indexOf(char, at) + 1
    if (!at) return 0
  }
  return 1
}

// Whether "/" at `from` starts a command: in formatted Live Preview, at the
// start of a block's text or after a space, outside code, links and tables.
function opens(state: EditorState, from: number) {
  if (!state.facet(formatting)) return false
  const line = state.doc.lineAt(from)
  if (from > line.from && !/\s/.test(state.sliceDoc(from - 1, from))) return false
  for (let node = syntaxTree(state).resolveInner(from, 1); node; ) {
    if (excluded.test(node.name)) return false
    if (!node.parent) break
    node = node.parent
  }
  return true
}

export function slashCommands(insert: (view: EditorView, kind: BlockKind) => void) {
  function apply(command: Command) {
    return (view: EditorView, completion: Completion, from: number, to: number) => {
      const { state } = view
      const line = state.doc.lineAt(from)
      const rest = state.sliceDoc(line.from, from) + state.sliceDoc(to, line.to)
      if (blocks.has(command.action)) {
        const removal = state.update({ changes: { from, to }, selection: { anchor: from } })
        const next = removal.state
        const kind = command.action as TextBlock
        const format = currentBlock(next) === kind ? null : formatSelection(next, kind)
        const changes = format?.changes ? removal.changes.compose(next.changes(format.changes)) : removal.changes
        view.dispatch({
          changes,
          selection: format?.selection ?? { anchor: from },
          annotations: [pickedCompletion.of(completion), isolateHistory.of('full')],
          userEvent: 'input.complete',
          scrollIntoView: true,
        })
        return
      }
      // A block replaces a line that only held its list or quote marker.
      const bare = !inline.has(command.action) && /^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]?\][ \t]*)?|>[ \t]*|#{1,6}[ \t]*)?$/.test(rest)
      view.dispatch({
        changes: bare ? { from: line.from, to: line.to } : { from, to },
        selection: { anchor: bare ? line.from : from },
        annotations: pickedCompletion.of(completion),
        userEvent: 'input.complete',
      })
      if (command.action === 'divider') insertBlock(view, 'divider')
      else insert(view, command.action as BlockKind)
    }
  }
  return (context: CompletionContext) => {
    const match = context.matchBefore(/\/[\p{L}\p{N} -]{0,30}$/u)
    if (!match || /^\/\s|\s\s/.test(match.text) || !opens(context.state, match.from)) return null
    const query = match.text.slice(1)
    // The full list keeps its sections; a search lists the best names first.
    const found = commands
      .map((command) => ({ command, score: rank(command, query) }))
      .filter((entry) => entry.score > 0)
    if (query.trim()) found.sort((a, b) => b.score - a.score)
    if (!found.length) return null
    const options = found.map(
      ({ command }): Completion & { icon: string } => ({
        label: command.label,
        detail: command.detail,
        type: 'slash',
        section: query.trim() ? undefined : sections[command.section],
        apply: apply(command),
        icon: command.icon,
      }),
    )
    return { from: match.from, to: context.pos, options, filter: false }
  }
}

export function slashIcon(completion: Completion) {
  const icon = (completion as Completion & { icon?: string }).icon
  if (!icon) return null
  const span = document.createElement('span')
  span.className = 'folio-slash-icon'
  span.setAttribute('aria-hidden', 'true')
  span.textContent = icon
  return span
}
