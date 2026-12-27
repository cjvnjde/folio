import type { Tree } from '@lezer/common'
import { parser } from '@lezer/markdown'
import { canvasPath, htmlPath, largestPdf, pdfPath, tablePath, textPath } from '../vault/fileTypes'
import { iconFolder } from '../vault/paths'
import type { Entry, Passage, ServerInfo } from '../api'
import type { EditorHandle } from '../editor/types'
import { matches, type Quoted } from '../markdown/passages'
import type { PromptDraft } from './drafts'

export const contextLimit = 6
export const passageLimit = 16
export const serverLimit = 4
const image = /\.(?:png|jpe?g|gif|webp)$/i

/** Whether the assistant can read a file. It reads a long text in parts, so its size doesn't matter. */
export function readable({ path, size, kind }: Entry) {
  if (kind === 'note') return true
  if (pdfPath.test(path)) return size <= largestPdf
  return [image, canvasPath, textPath, tablePath, htmlPath, /\.svg$/i].some((type) => type.test(path))
}

/** What a prompt can name after "@": files by their path, and MCP servers. */
export interface ContextFiles {
  files: Map<string, Entry>
  /** By their name in small letters. */
  servers: Map<string, ServerInfo>
  longest: number
}

export function contextFiles(entries: Entry[], id: string, named: ServerInfo[] = []): ContextFiles {
  const files = new Map<string, Entry>()
  const servers = new Map(named.map((server) => [server.name.toLowerCase(), server]))
  let longest = Math.max(0, ...named.map(({ name }) => name.length))
  for (const entry of entries) {
    if (entry.deleted || entry.id === id || entry.kind === 'folder') continue
    if (entry.kind === 'asset' && entry.path.startsWith(`${iconFolder}/`)) continue
    files.set(entry.path, entry)
    longest = Math.max(longest, entry.path.length)
  }
  return { files, servers, longest }
}

export function attachments(ranges: { entry: Entry }[]) {
  const unique = new Map(ranges.map(({ entry }) => [entry.id, entry]))
  const autoIds: string[] = [],
    linkIds: string[] = []
  for (const [id, entry] of unique) {
    if (readable(entry)) autoIds.push(id)
    else linkIds.push(id)
  }
  return { entries: [...unique.values()], autoIds, linkIds }
}

export function codeAt(tree: Tree, pos: number) {
  for (let node = tree.resolve(pos, -1); ;) {
    if (node.name === 'InlineCode') return pos < node.to ? 'inline' : null
    if (node.name === 'CodeBlock') return 'indented'
    if (node.name === 'FencedCode') {
      const end = node.lastChild
      return end?.name === 'CodeMark' && end.from > node.from && pos >= end.to ? null : 'fence'
    }
    if (!node.parent) return null
    node = node.parent
  }
}

// What can be before the "@" of a name: a space, a dash, or a quote or bracket of any language.
const opening = String.raw`(?:^|[\s"'–—\p{Ps}\p{Pi}\p{Pf}])`
const unfinished = new RegExp(`${opening}@([^\\n@]*)$`, 'u')

/** What is written after an "@" at the end of a text, which can become a name. */
export const startedName = (text: string) => (text.includes('@') ? unfinished.exec(text)?.[1] : undefined)

export function mentions(text: string, { files, servers: named, longest }: ContextFiles) {
  const ranges: { from: number; to: number; entry: Entry }[] = []
  const servers: { from: number; to: number; server: ServerInfo }[] = []
  const ids = new Set<string>()
  // Examples in Markdown code are not requests to share matching vault files.
  const tree = longest && text.includes('@') ? parser.parse(text) : null
  // Match the longest complete vault path, not just the first word or extension.
  const start = new RegExp(`${opening}(?:[*~]+|<u>)?@`, 'gu')
  while (start.exec(text)) {
    const from = start.lastIndex - 1
    if (tree && codeAt(tree, from + 1)) continue
    // A file named "selection" must never be attached by a passage token.
    if (/^@selection:[1-9]\d*(?![\p{L}\p{N}_/])/u.test(text.slice(from))) continue
    const limit = Math.min(text.length, from + 1 + longest)
    let match: Entry | undefined
    let server: ServerInfo | undefined
    for (let end = from + 2; end <= limit; end++) {
      const next = text[end]
      if (
        next &&
        !/[\s,;:!?"'*~–—…、。，；：！？\p{Pe}\p{Pi}\p{Pf}]/u.test(next) &&
        !(next === '.' && !/\w/.test(text[end + 1] ?? '')) &&
        !text.startsWith('</u>', end)
      )
        continue
      const name = text.slice(from + 1, end)
      match = files.get(name) ?? match
      server = named.get(name.toLowerCase()) ?? server
      if (next === '\n') break
    }
    if (match) {
      const to = from + 1 + match.path.length
      ranges.push({ from, to, entry: match })
      ids.add(match.id)
      start.lastIndex = to
    } else if (server) {
      const to = from + 1 + server.name.length
      servers.push({ from, to, server })
      start.lastIndex = to
    }
  }
  return { ranges, ids, servers }
}

/** What goes along with a message for the files and servers that it names. */
export function sharedBy(text: string, index: ContextFiles) {
  const { ranges, servers } = mentions(text, index)
  const { autoIds, linkIds } = attachments(ranges)
  return { autoIds, linkIds, servers: [...new Set(servers.map(({ server }) => server.name))] }
}

/** The passages that a message quotes. */
export function quotedPassages({ text, passages }: PromptDraft) {
  const quoted = new Set(passageMentions(text, passages).map(({ passage }) => passage))
  return quoted.size ? [...quoted] : undefined
}

/** Whether a message names and quotes no more than one can have. */
export function fits(message: PromptDraft, index: ContextFiles) {
  const { autoIds, linkIds, servers } = sharedBy(message.text, index)
  return (
    autoIds.length + linkIds.length <= contextLimit &&
    servers.length <= serverLimit &&
    (quotedPassages(message)?.length ?? 0) <= passageLimit
  )
}

export function passageLabel(id: number) {
  return `@selection:${id}`
}

/** A message with the words of its passages, for a place that has no passages. */
export const inWords = (text: string, passages?: Passage[]) =>
  passageMentions(text, passages).reduceRight(
    (words, { from, to, passage }) => `${words.slice(0, from)}“${passage.quote}”${words.slice(to)}`,
    text,
  )

/** Whether two passages of one text, or of a file, are the same. */
export function sameRange(a: Quoted, b: Quoted) {
  return a.from === b.from && a.quote === b.quote && a.file === b.file && a.page === b.page
}

/** Shows a passage in the note, or in the file that it is from. */
export function showPassage(
  editor: EditorHandle | null,
  passage: Quoted,
  onError: (message: string) => void,
) {
  const { file, page, quote, from, to } = passage
  if (file) {
    if (!editor?.openFile(file, { page, words: quote })) onError('This file is gone.')
  } else if (editor && matches(editor.getText(), passage)) editor.jump(from, to)
  else onError('This passage has changed since you selected it.')
}

/** Whether the words of a passage are still where they were. Those of a file are only quoted. */
export const isThere = (text: string, passage: Quoted) => !!passage.file || matches(text, passage)

export function addPassage(passages: Passage[] = [], range: Quoted) {
  const existing = passages.find((p) => sameRange(p, range))
  const passage = existing ?? {
    id: Math.max(0, ...passages.map((p) => p.id)) + 1,
    from: range.from,
    to: range.to,
    quote: range.quote,
    ...(range.file && { file: range.file, page: range.page }),
  }
  return { passage, passages: existing ? passages : [...passages, passage] }
}

// Only tokens still present in the prompt grant a passage to this turn.
// Retain their original numbers across deletion, reordering and undo.
export function passageMentions(text: string, passages: Passage[] = []) {
  if (!passages.length || !text.includes('@selection:')) return []
  const tree = parser.parse(text)
  const refs = []
  for (const match of text.matchAll(/(?<![\p{L}\p{N}_@/])@selection:([1-9]\d*)(?![\p{L}\p{N}_/])/gu)) {
    const from = match.index
    const passage = passages.find((p) => String(p.id) === match[1])
    if (passage && !codeAt(tree, from + 1)) refs.push({ from, to: from + match[0].length, passage })
  }
  return refs
}
