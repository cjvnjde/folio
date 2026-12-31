import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Range } from '@codemirror/state'
import {
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view'
import type { ServerInfo } from '../../api'
import { namesIn, startedName } from '../../markdown/mentions'
import { headerLimit, properties } from '../../markdown/properties'
import { automationNotes, skillNotes } from '../../vault/noteFolders'
import { isProject } from '../../vault/projects'
import { redraw } from '../text/reveal'
import type { EditorProps } from '../types'
import { literal, type Suggestion } from './completions'

// MCP servers that a note names for the assistant, as in "Look up new words in @English". A name
// means one only where the assistant follows the text: in a project note, in a skill or
// automation, and in the property `instructions` of any note.

/** The property with the owner's words about how to work on one note. */
export const instructions = 'instructions'

// Finds them by a part of their name, as in the chat. A finished name leaves Enter alone.
function matching(servers: ServerInfo[], typed: string) {
  const query = typed.toLowerCase()
  return servers.filter(({ name }) => name.toLowerCase().includes(query) && name.toLowerCase() !== query)
}

/** Finds the servers that a text names. */
export function serversIn(text: string, servers: ServerInfo[] = [], skip?: (at: number) => boolean) {
  const longest = Math.max(0, ...servers.map(({ name }) => name.length))
  const known = new Map(servers.map((server) => [server.name.toLowerCase(), server]))
  return namesIn(text, longest, (name) => known.get(name.toLowerCase()), skip)
}

/** What an "@" at the end of a text offers, and the text with one of these names. */
export function namesAtEnd(text: string, servers: ServerInfo[] = []) {
  const typed = startedName(text)
  if (typed === undefined) return
  return {
    names: matching(servers, typed).map(({ name }) => name),
    withName: (name: string) => text.slice(0, text.length - typed.length) + name,
  }
}

const label = ({ host }: ServerInfo) =>
  Decoration.mark({ class: 'folio-server', attributes: { title: `MCP server ${host}`, spellcheck: 'false' } })

/** Tells for a place in a note whether the assistant follows what is there. */
function followed(state: EditorState, doc: EditorProps['doc']) {
  const all = isProject(doc) || skillNotes.has(doc.path) || automationNotes.has(doc.path)
  const header = state.sliceDoc(0, 3) === '---' ? properties(state.sliceDoc(0, headerLimit + 8)) : undefined
  const words = header?.fields.find(({ name }) => name === instructions)
  return (at: number) => (!!words && words.from <= at && at <= words.to) || (all && !literal(state, at))
}

/** Offers the servers after an "@". */
export function serverSuggestions(props: () => Pick<EditorProps, 'doc' | 'servers'>) {
  return ({ state, pos }: CompletionContext): CompletionResult | null => {
    const { doc, servers } = props()
    if (!servers?.length) return null
    const typed = startedName(state.sliceDoc(state.doc.lineAt(pos).from, pos))
    if (typed === undefined) return null
    const from = pos - typed.length - 1
    const options = matching(servers, typed).map(({ name, host }): Suggestion => {
      return { label: '@' + name, displayLabel: name, detail: host, icon: 'plug', boost: 1 }
    })
    return options.length && followed(state, doc)(from) ? { from, options } : null
  }
}

/** Shows the names of servers as labels. */
export const serverLabels = (props: () => Pick<EditorProps, 'doc' | 'servers'>) =>
  ViewPlugin.fromClass(
    class {
      labels: DecorationSet
      private stale = false
      constructor(view: EditorView) {
        this.labels = this.draw(view)
      }
      update({ view, changes, docChanged, viewportChanged, startState, state, transactions }: ViewUpdate) {
        this.stale ||=
          docChanged ||
          viewportChanged ||
          syntaxTree(startState) !== syntaxTree(state) ||
          transactions.some(({ effects }) => effects.some((effect) => effect.is(redraw)))
        // Another mark around it would end the word that an input method composes.
        if (view.composing) this.labels = this.labels.map(changes)
        else if (this.stale) this.labels = this.draw(view)
      }
      private draw({ state, visibleRanges }: EditorView) {
        this.stale = false
        const { doc, servers } = props()
        if (!servers?.length) return Decoration.none
        const follows = followed(state, doc)
        const labels: Range<Decoration>[] = []
        let done = 0
        for (const { from, to } of visibleRanges) {
          const start = Math.max(done, state.doc.lineAt(from).from)
          done = Math.max(done, state.doc.lineAt(to).to)
          const text = state.sliceDoc(start, done)
          for (const { from, to, named } of serversIn(text, servers, (at) => !follows(start + at)))
            labels.push(label(named).range(start + from, start + to))
        }
        return Decoration.set(labels)
      }
    },
    { decorations: ({ labels }) => labels },
  )
