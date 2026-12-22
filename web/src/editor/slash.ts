import { closeCompletion, pickedCompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete'
import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { label } from '../navigation/files'
import type { BlockKind, Entry } from '../types'
import { currentBlock, formatSelection, formatting, type TextBlock } from './format'
import type { IconName } from './icons'

type Action = TextBlock | BlockKind

interface Command {
  label: string
  action: Action
  icon: IconName
  section: 'Text' | 'Insert'
  aliases?: string
}

// In the order of the text type and Insert menus of the top bar.
const commands: Command[] = [
  { label: 'Text', action: 'text', icon: 'type', section: 'Text', aliases: 'paragraph plain normal body' },
  { label: 'Heading 1', action: 'h1', icon: 'heading1', section: 'Text', aliases: 'title h1 header' },
  { label: 'Heading 2', action: 'h2', icon: 'heading2', section: 'Text', aliases: 'subtitle h2 header' },
  { label: 'Heading 3', action: 'h3', icon: 'heading3', section: 'Text', aliases: 'h3 header' },
  { label: 'Bulleted list', action: 'bullet', icon: 'bullets', section: 'Text', aliases: 'ul unordered' },
  { label: 'Numbered list', action: 'number', icon: 'numbers', section: 'Text', aliases: 'ol ordered' },
  { label: 'Checklist', action: 'task', icon: 'checklist', section: 'Text', aliases: 'todo to-do task check' },
  { label: 'Quote', action: 'quote', icon: 'quote', section: 'Text', aliases: 'blockquote citation' },
  { label: 'Image or video', action: 'pictures', icon: 'image', section: 'Insert', aliases: 'picture photo media movie clip' },
  { label: 'Generate image', action: 'generate', icon: 'sparkles', section: 'Insert', aliases: 'ai picture create' },
  { label: 'Image or video from link', action: 'linked', icon: 'link', section: 'Insert', aliases: 'url youtube vimeo web embed' },
  { label: 'Table', action: 'table', icon: 'table', section: 'Insert', aliases: 'grid columns rows' },
  { label: 'Divider', action: 'divider', icon: 'divider', section: 'Insert', aliases: 'hr rule line separator' },
  { label: 'Callout', action: 'callout', icon: 'info', section: 'Insert', aliases: 'note tip important warning caution alert admonition' },
  { label: 'Collapsible', action: 'details', icon: 'collapsible', section: 'Insert', aliases: 'expand toggle details fold accordion spoiler' },
  { label: 'Dynamic view', action: 'view', icon: 'filter', section: 'Insert', aliases: 'query database list notes' },
  { label: 'Diagram', action: 'diagram', icon: 'workflow', section: 'Insert', aliases: 'mermaid flowchart chart' },
  { label: 'Inline code', action: 'inlineCode', icon: 'code', section: 'Insert', aliases: 'monospace' },
  { label: 'Code block', action: 'code', icon: 'codeBlock', section: 'Insert', aliases: 'snippet pre' },
  { label: 'HTML preview', action: 'html', icon: 'fileCode', section: 'Insert', aliases: 'embed web page' },
  { label: 'Live chart', action: 'chart', icon: 'chart', section: 'Insert', aliases: 'graph plot data' },
  { label: 'Equation', action: 'equation', icon: 'radical', section: 'Insert', aliases: 'math formula latex inline' },
  { label: 'Equation block', action: 'math', icon: 'sigma', section: 'Insert', aliases: 'math formula latex display' },
  { label: 'Attach files…', action: 'file', icon: 'paperclip', section: 'Insert', aliases: 'upload attachment pdf' },
]

// Sections sort by name unless ranked.
const sections = {
  Text: { name: 'Text', rank: 0 },
  Insert: { name: 'Insert', rank: 1 },
  Templates: { name: 'Templates', rank: 2 },
}
// Notes that can be added to this one, in place of the command between two positions.
export interface TemplateCommands {
  list: () => Entry[]
  insert: (view: EditorView, entry: Entry, from: number, to: number) => void
  preview: (entry: Entry) => Exclude<Completion['info'], string | undefined>
}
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

export function slashCommands(
  insert: (view: EditorView, kind: BlockKind) => void,
  // Some commands need a model that may not be set up.
  available: (action: Action) => boolean = () => true,
  templates?: TemplateCommands,
) {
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
      insert(view, command.action as BlockKind)
    }
  }
  return (context: CompletionContext) => {
    const match = context.matchBefore(/\/[\p{L}\p{N} -]{0,30}$/u)
    if (!match || /^\/\s|\s\s/.test(match.text) || !opens(context.state, match.from)) return null
    const query = match.text.slice(1)
    // The full list keeps its sections; a search lists the best names first.
    const section = (name: keyof typeof sections) => (query.trim() ? undefined : sections[name])
    const all: { option: Completion & { icon: IconName }; aliases?: string }[] = commands
      .filter((command) => available(command.action))
      .map((command) => ({
        option: { label: command.label, section: section(command.section), apply: apply(command), icon: command.icon },
        aliases: command.aliases,
      }))
    for (const entry of templates?.list() ?? [])
      all.push({
        option: {
          label: label(entry),
          section: section('Templates'),
          apply(view, _, from, to) {
            closeCompletion(view)
            templates!.insert(view, entry, from, to)
          },
          info: templates!.preview(entry),
          icon: 'template',
        },
        aliases: 'templates',
      })
    const found = all
      .map(({ option, aliases }) => ({ option, score: rank({ label: option.label, aliases }, query) }))
      .filter((entry) => entry.score > 0)
    if (query.trim()) found.sort((a, b) => b.score - a.score)
    if (!found.length) return null
    const options = found.map(({ option }) => option)
    return { from: match.from, to: context.pos, options, filter: false }
  }
}
