import { parser } from '@lezer/markdown'
import {
  canvasPath,
  documentPath,
  htmlPath,
  largestPdf,
  pdfPath,
  tablePath,
  textPath,
} from '../../vault/fileTypes'
import { iconFolder } from '../../vault/paths'
import { namesIn } from '../../markdown/mentions'
import type { Entry, ServerInfo } from '../../api'
import { codeAt } from './codeAt'
import type { PromptDraft } from './drafts'
import { partLimit, startsLabel } from './parts'

export const contextLimit = 6
export const serverLimit = 4
const image = /\.(?:png|jpe?g|gif|webp)$/i

/** Whether the assistant can read a file, or look into a folder. It reads a long text in parts, and single files of a ZIP. */
function readable({ path, size, kind }: Entry) {
  if (kind !== 'asset') return true
  if (pdfPath.test(path) || documentPath.test(path)) return size <= largestPdf
  return [image, canvasPath, textPath, tablePath, htmlPath, /\.(?:svg|zip)$/i].some((type) => type.test(path))
}

/** What names a file or a folder after the "@". The slash tells a folder from anything else. */
export const nameFor = ({ kind, path }: Entry) => (kind === 'folder' ? `${path}/` : path)

/** What a prompt can name after "@": files and folders by their path, and MCP servers. */
export interface ContextFiles {
  /** The folders are last. */
  files: Map<string, Entry>
  /** By their name in small letters. */
  servers: Map<string, ServerInfo>
  longest: number
}

export function contextFiles(entries: Entry[], id: string, named: ServerInfo[] = []): ContextFiles {
  const files = new Map<string, Entry>()
  const servers = new Map(named.map((server) => [server.name.toLowerCase(), server]))
  let longest = Math.max(0, ...named.map(({ name }) => name.length))
  const folders: Entry[] = []
  const add = (entry: Entry) => {
    const name = nameFor(entry)
    files.set(name, entry)
    longest = Math.max(longest, name.length)
  }
  for (const entry of entries) {
    if (entry.deleted || entry.id === id) continue
    if (entry.kind !== 'note' && nameFor(entry).startsWith(`${iconFolder}/`)) continue
    if (entry.kind === 'folder') folders.push(entry)
    else add(entry)
  }
  folders.forEach(add)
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

/** The files, folders and servers that a text names. In Markdown, one in an example of code is none. */
export function mentions(text: string, { files, servers: named, longest }: ContextFiles, plain = false) {
  const ranges: { from: number; to: number; entry: Entry }[] = []
  const servers: { from: number; to: number; server: ServerInfo }[] = []
  const tree = !plain && longest && text.includes('@') ? parser.parse(text) : null
  const found = namesIn<Entry | ServerInfo>(
    text,
    longest,
    (name) => files.get(name) ?? named.get(name.toLowerCase()),
    // A file named "quote" must never be attached by the label of a part.
    (at) => (!!tree && !!codeAt(tree, at + 1)) || startsLabel(text.slice(at)),
  )
  for (const { from, to, named } of found)
    if ('path' in named) ranges.push({ from, to, entry: named })
    else servers.push({ from, to, server: named })
  return { ranges, ids: new Set(ranges.map(({ entry }) => entry.id)), servers }
}

/** What goes along with a message for the files and servers that it names. */
export function sharedBy(text: string, index: ContextFiles) {
  const { ranges, servers } = mentions(text, index)
  const { autoIds, linkIds } = attachments(ranges)
  return { autoIds, linkIds, servers: [...new Set(servers.map(({ server }) => server.name))] }
}

/** Whether a message names and points at no more than one can. */
export function fits(message: PromptDraft, index: ContextFiles) {
  const { autoIds, linkIds, servers } = sharedBy(message.text, index)
  return (
    autoIds.length + linkIds.length <= contextLimit &&
    servers.length <= serverLimit &&
    (message.passages?.length ?? 0) <= partLimit
  )
}
