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
import type { Choice } from '../../icons/emojiSearch'
import { readRecentEmoji, readSkinTone, rememberEmoji } from '../../icons/emojiState'
import { normalize } from '../../icons/normalize'
import { loadPart } from '../../lib/lazyPart'
import { folded } from '../../lib/text'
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
import { quoteMarks } from '../text/lists'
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
const inline = new Set<Action>(['equation', 'footnote', 'inlineCode', 'emoji'])
// These ask for something first. What they add stays in the quote or callout around them.
const asking = new Set<Action>(['image', 'generate', 'linked', 'pictures', 'voice', 'file'])

// Shown after "/emoji " before the owner has picked any emoji yet.
const starterEmoji = ['👍', '❤️', '🔥', '🎉', '🚀', '✅', '💡', '😀']

let searchModule: Promise<typeof import('../../icons/emojiSearch')> | undefined
const loadEmojiSearch = () =>
  (searchModule ??= loadPart(import('../../icons/emojiSearch')).catch((error) => {
    searchModule = undefined
    throw error
  }))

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
const emojiSections = {
  Recent: { name: 'Recent', rank: 0 },
  Emoji: { name: 'Emoji', rank: 1 },
  More: {
    name: 'More',
    rank: 2,
    header() {
      const rule = document.createElement('span')
      rule.className = 'cm-completionRule'
      return rule
    },
  },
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
  const q = folded(query.trim())
  if (!q) return 1
  const label = folded(command.label)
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

function insertEmoji(emoji: string) {
  return (view: EditorView, completion: Completion, from: number, to: number) => {
    rememberEmoji(emoji)
    view.dispatch({
      changes: { from, to, insert: emoji },
      selection: { anchor: from + emoji.length },
      annotations: [pickedCompletion.of(completion), isolateHistory.of('full')],
      userEvent: 'input.complete',
      scrollIntoView: true,
    })
  }
}

async function emojiSuggestions(
  context: CompletionContext,
  from: number,
  query: string,
  insert: (view: EditorView, kind: BlockKind, query?: string) => void,
) {
  const { baseOf, emojiForTone, findEmoji, searchEmoji } = await loadEmojiSearch()
  if (context.aborted) return null
  const recent = readRecentEmoji()
  const tone = readSkinTone()
  const trimmed = query.trim()
  const options: Suggestion[] = []

  if (!trimmed) {
    if (recent.length) {
      for (const emoji of recent.slice(0, 8)) {
        const description = findEmoji(emoji)?.item.description ?? emoji
        options.push({
          label: description,
          emoji,
          section: emojiSections.Recent,
          apply: insertEmoji(emoji),
        })
      }
    } else {
      for (const raw of starterEmoji) {
        const choice = findEmoji(raw)
        if (!choice) continue
        const item = emojiForTone(choice, tone)
        options.push({
          label: item.description,
          emoji: item.emoji,
          section: emojiSections.Emoji,
          apply: insertEmoji(item.emoji),
        })
      }
    }
  } else {
    const recentByBase = new Map<string, { emoji: string; order: number }>()
    recent.forEach((emoji, order) => {
      const base = baseOf(emoji)?.item.emoji ?? emoji
      if (!recentByBase.has(base)) recentByBase.set(base, { emoji, order })
    })
    // Several words can be text that just goes on. They have to say word by word which emoji is meant.
    const terms = normalize(trimmed).split(/[\s,]+/)
    const isNamed = ({ words }: Choice) =>
      terms.length < 2 || terms.every((term) => words.some((word) => word.startsWith(term)))
    const matches = searchEmoji(trimmed).filter(isNamed)
    // As with the other commands, Enter then starts a new line.
    if (!matches.length) return null
    const ranked = matches
      .map((choice, index) => {
        const hit = choice.variant ? undefined : recentByBase.get(choice.item.emoji)
        return { choice, hit, index }
      })
      .sort((a, b) => {
        if (a.hit && !b.hit) return -1
        if (!a.hit && b.hit) return 1
        if (a.hit && b.hit) return a.hit.order - b.hit.order
        return a.index - b.index
      })
    for (const { choice, hit } of ranked.slice(0, 10)) {
      const item = choice.variant ? choice.item : emojiForTone(choice, tone)
      const emoji = hit ? hit.emoji : item.emoji
      const description = hit
        ? (findEmoji(hit.emoji)?.item.description ?? item.description)
        : item.description
      options.push({
        label: description,
        detail: hit ? 'Recent' : undefined,
        emoji,
        section: emojiSections.Emoji,
        apply: insertEmoji(emoji),
      })
    }
  }

  options.push({
    label: 'Browse all emoji…',
    icon: 'smile',
    section: emojiSections.More,
    apply(view, completion, start, end) {
      view.dispatch({
        changes: { from: start, to: end },
        selection: { anchor: start },
        annotations: [pickedCompletion.of(completion), Transaction.addToHistory.of(true)],
        userEvent: 'input.complete',
      })
      insert(view, 'emoji', trimmed)
    },
  })
  return { from, to: context.pos, options, filter: false }
}

export function slashCommands(
  insert: (view: EditorView, kind: BlockKind, query?: string) => void,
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
      const bare = asks && !quoteMarks(next.doc.lineAt(from).text) ? bareLine(next) : null
      const changes = removal.changes.compose(next.changes(bare ?? []))
      view.dispatch({
        changes,
        selection: { anchor: changes.mapPos(from) },
        // The block and the command that made it are one step to undo.
        annotations: [
          pickedCompletion.of(completion),
          Transaction.addToHistory.of(asks || action === 'emoji'),
        ],
        userEvent: 'input.complete',
      })
      insert(view, action as BlockKind)
    }
  }
  return (context: CompletionContext) => {
    const emojiMatch = available('emoji') ? context.matchBefore(/\/emoji[ \t][^\n]{0,40}$/iu) : null
    if (emojiMatch && opens(context.state, emojiMatch.from)) {
      const emojiQuery = /^\/emoji[ \t](.*)$/iu.exec(emojiMatch.text)
      if (emojiQuery) return emojiSuggestions(context, emojiMatch.from, emojiQuery[1], insert)
    }
    const match = context.matchBefore(/\/[\p{L}\p{N} -]{0,30}$/u)
    if (!match || /^\/\s|\s\s/.test(match.text) || !opens(context.state, match.from)) return null
    const query = match.text.slice(1)
    const titled = !!calloutTitleAt(context.state, match.from)
    const recentPreview = readRecentEmoji().slice(0, 3).join(' ')
    // The full list keeps its sections; a search lists the best names first.
    const section = (name: keyof typeof sections) => (query.trim() || titled ? undefined : sections[name])
    const commands = titled ? inTitle : query.trim() ? searched : all
    const offers: { option: Suggestion; aliases?: string }[] = commands
      .filter((command) => available(command.action))
      .map(({ action, label, icon, detail, aliases, section: name }) => {
        const type = isCalloutType(action) ? action : undefined
        const hint = action === 'emoji' ? recentPreview || undefined : titled ? undefined : detail
        return {
          option: {
            label,
            detail: hint,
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
