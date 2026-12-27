import {
  closeCompletion,
  pickedCompletion,
  type Completion,
  type CompletionContext,
} from '@codemirror/autocomplete'
import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { Transaction, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { label } from '../../vault/titles'
import type { Entry } from '../../api'
import { enclosing, isOwnBlock } from '../../markdown/nodes'
import type { BlockKind } from '../types'
import { literal, type Suggestion } from '../marks/completions'
import { calloutCommands, insertCommands, textBlocks, type Block } from './blocks'
import {
  calloutStyle,
  calloutTitleAt,
  isCalloutType,
  setCalloutType,
  type CalloutType,
} from '../marks/callouts'
import { currentBlock, formatSelection, type TextBlock } from '../typing/format'
import { bareLine } from '../text/newBlock'
import { formatting } from '../text/presentation'
import type { Span } from '../text/textChanges'

type Action = TextBlock | BlockKind

interface Command extends Block<Action> {
  section: keyof typeof sections
  // What it is, for a name that could mean more.
  detail?: string
}

const text = new Set<Action>(textBlocks.map((block) => block.action))
// These go into the line's own text.
const inline = new Set<Action>(['equation', 'footnote', 'inlineCode'])
// These ask for something first. What the last three add can also stay in a callout.
const asking = new Set<Action>(['image', 'generate', 'linked', 'pictures', 'voice', 'file'])
const staying = new Set<Action>(['pictures', 'voice', 'file'])

const texts = textBlocks.map((block): Command => ({ ...block, section: 'Text' }))
const inserts = insertCommands.map((block): Command => ({ ...block, section: 'Insert' }))
const types = calloutCommands.map((block): Command => ({ ...block, section: 'Insert', detail: 'Callout' }))
// The full list, and what a search looks through.
const all = [...texts, ...inserts]
const searched = all.flatMap((command) => (command.action === 'callout' ? types : [command]))
// The title of a callout has no room for a block. It can get another type there.
const inTitle = [...types, ...inserts.filter(({ action }) => inline.has(action))]

// Sections sort by name unless ranked.
const sections = {
  Text: { name: 'Text', rank: 0 },
  Insert: { name: 'Insert', rank: 1 },
  Templates: { name: 'Templates', rank: 2 },
}
// Notes that can be added to this one, in place of the command between two positions.
export interface TemplateCommands {
  list: () => Entry[]
  /** In place of the command that was typed for it, or at the end of the note. */
  insert: (view: EditorView, entry: Entry, typed?: Span) => Promise<void>
  preview: (entry: Entry) => Exclude<Completion['info'], string | undefined>
}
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

// Whether a picture or another embed ends here. It is drawn, so no word goes on after it.
function isPicture(state: EditorState, to: number) {
  const embed = enclosing(syntaxTree(state).resolveInner(to, -1), (name) =>
    /^(?:Image|WikiEmbed)$/.test(name),
  )
  return embed?.to === to
}

// Whether "/" at `from` starts a command: in formatted Live Preview, at the
// start of a block's text, after a space or after a picture, outside code, links and tables.
function opens(state: EditorState, from: number) {
  if (!state.facet(formatting)) return false
  const line = state.doc.lineAt(from)
  if (from > line.from && !/\s/.test(state.sliceDoc(from - 1, from)) && !isPicture(state, from)) return false
  if (literal(state, from) || enclosing(syntaxTree(state).resolveInner(from, 1), isOwnBlock)) return false
  return true
}

// Changes the type of the callout, and takes the command and the space before it out of
// its title.
function changeType(type: CalloutType) {
  return (view: EditorView, completion: Completion, from: number, to: number) => {
    const { state } = view
    const callout = calloutTitleAt(state, from)!
    const { title } = callout
    const spare = from > title.from && (to === title.to || /\s/.test(state.sliceDoc(to, to + 1)))
    const changes = state.changes([
      setCalloutType(callout, type)?.changes ?? [],
      { from: spare ? from - 1 : from, to },
    ])
    view.dispatch({
      changes,
      annotations: [pickedCompletion.of(completion), isolateHistory.of('full')],
      userEvent: 'input.complete',
      scrollIntoView: true,
    })
  }
}

export function slashCommands(
  insert: (view: EditorView, kind: BlockKind) => void,
  // Some commands need a model that may not be set up.
  available: (action: Action) => boolean = () => true,
  templates?: TemplateCommands,
) {
  function apply(action: Action) {
    return (view: EditorView, completion: Completion, from: number, to: number) => {
      const { state } = view
      const removal = state.update({ changes: { from, to }, selection: { anchor: from } })
      const next = removal.state
      if (text.has(action)) {
        const kind = action as TextBlock
        // An item in a quote is both.
        const quoted = kind === 'quote' && /^[ \t]*>/.test(next.doc.lineAt(from).text)
        const format = quoted || currentBlock(next) === kind ? null : formatSelection(next, kind)
        const changes = format?.changes
          ? removal.changes.compose(next.changes(format.changes))
          : removal.changes
        view.dispatch({
          changes,
          selection: format?.selection ?? { anchor: from },
          annotations: [pickedCompletion.of(completion), isolateHistory.of('full')],
          userEvent: 'input.complete',
          scrollIntoView: true,
        })
        return
      }
      const asks = asking.has(action)
      let bare = asks ? bareLine(next) : null
      if (staying.has(action) && bare && bare.from < next.doc.lineAt(from).from) bare = null
      const changes = removal.changes.compose(next.changes(bare ?? []))
      view.dispatch({
        changes,
        selection: { anchor: changes.mapPos(from) },
        // The block and the command that made it are one step to undo.
        annotations: [pickedCompletion.of(completion), Transaction.addToHistory.of(asks)],
        userEvent: 'input.complete',
      })
      insert(view, action as BlockKind)
    }
  }
  return (context: CompletionContext) => {
    const match = context.matchBefore(/\/[\p{L}\p{N} -]{0,30}$/u)
    if (!match || /^\/\s|\s\s/.test(match.text) || !opens(context.state, match.from)) return null
    const query = match.text.slice(1)
    const titled = !!calloutTitleAt(context.state, match.from)
    // The full list keeps its sections; a search lists the best names first.
    const section = (name: keyof typeof sections) => (query.trim() || titled ? undefined : sections[name])
    const commands = titled ? inTitle : query.trim() ? searched : all
    const offers: { option: Suggestion; aliases?: string }[] = commands
      .filter((command) => available(command.action))
      .map(({ action, label, icon, detail, aliases, section: name }) => {
        const type = isCalloutType(action) ? action : undefined
        return {
          option: {
            label,
            detail: titled ? undefined : detail,
            section: section(name),
            apply: titled && type ? changeType(type) : apply(action),
            icon,
            className: type && `callout callout-${calloutStyle(type).kind}`,
          },
          aliases,
        }
      })
    for (const entry of titled ? [] : (templates?.list() ?? []))
      offers.push({
        option: {
          label: label(entry),
          section: section('Templates'),
          apply(view, _, from, to) {
            closeCompletion(view)
            void templates!.insert(view, entry, { from, to })
          },
          info: templates!.preview(entry),
          icon: 'template',
        },
        aliases: 'templates',
      })
    const found = offers
      .map(({ option, aliases }) => ({ option, score: rank({ label: option.label, aliases }, query) }))
      .filter((entry) => entry.score > 0)
    if (query.trim()) found.sort((a, b) => b.score - a.score)
    if (!found.length) return null
    const options = found.map(({ option }) => option)
    return { from: match.from, to: context.pos, options, filter: false }
  }
}
