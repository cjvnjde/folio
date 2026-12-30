import slugify from '@sindresorhus/slugify'
import type { ChatInfo, Entry } from '../api'
import { demo } from '../lib/demo'
import { noteName } from './paths'

// A page lives at /n/launch-plan-k3f9x2. Only the code at the end finds the
// file. The name is for people, so an address with an old one keeps working.
// The code is the end of the file's ID in base 36, so nothing has to be stored.
// LinksTo in internal/vault/paths.go reads the same addresses.
//
// The demo on the website is a single file and not a server that knows such addresses, so
// the page is in the query there.
const shortest = 6
const longestName = 60
const uuid = /^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i
const codes = new Map<string, string>()

/** The address of the app without a page. */
export const home: string = import.meta.env.BASE_URL
const prefix = demo ? `${home}?n=` : '/n/'

/** The address of a page that is known by its ID only. */
export const addressOf = (page: string) => prefix + encodeURIComponent(page)

/** The page that an address names, if it is one of a page. */
export function pageIn({ pathname, search }: Pick<URL, 'pathname' | 'search'>) {
  if (demo) return new URLSearchParams(search).get('n') ?? undefined
  return /^\/n\/([\w-]+)/.exec(pathname)?.[1]
}

type Chat = Pick<ChatInfo, 'id' | 'documentId' | 'folder'>

/** The address of a chat that has the page to itself. That of a note or folder names it too. */
export const chatAddress = ({ id, documentId, folder }: Chat) =>
  `/chat/${encodeURIComponent(id)}` +
  (documentId ? `?${folder ? 'folder' : 'note'}=${encodeURIComponent(documentId)}` : '')

/** The chat that an address names, if it is one of a chat. */
export function chatIn({ pathname, search }: Pick<URL, 'pathname' | 'search'>): Chat | undefined {
  const id = /^\/chat\/([\w-]+)$/.exec(pathname)?.[1]
  if (!id) return undefined
  const params = new URLSearchParams(search)
  const folder = params.get('folder')
  if (folder) return { id, documentId: folder, folder: true }
  return { id, documentId: params.get('note') || undefined }
}

function code({ id, kind }: Entry) {
  if (kind === 'folder') return ''
  let code = codes.get(id)
  if (code === undefined) {
    code = uuid.test(id)
      ? BigInt('0x' + id.replaceAll('-', ''))
          .toString(36)
          .padStart(25, '0')
      : ''
    codes.set(id, code)
  }
  return code
}

function readableName(path: string) {
  const name = noteName(path)
  const slug = slugify(name, { decamelize: false })
  return slug.length > longestName ? slug.slice(0, longestName + 1).replace(/-[^-]*$/, '') : slug
}

export function pageAddress(entry: Entry, entries: Entry[]) {
  const full = code(entry)
  // About 1 in 45 vaults with 10,000 files has two that end alike. Those get
  // as many more characters as it takes to tell them apart.
  let size = shortest
  while (
    size <= full.length &&
    entries.some((other) => other.id !== entry.id && code(other).endsWith(full.slice(-size)))
  )
    size++
  if (size > full.length) return addressOf(entry.id)
  return prefix + [readableName(entry.path), full.slice(-size)].filter(Boolean).join('-')
}

// Finds what the part after /n/ stands for: a file ID, or a name and a code. A
// link from before a clash fits several files, and only the owner knows which.
export function findPages(page: string, entries: Entry[]) {
  const exact = entries.find((entry) => entry.id === page)
  if (exact) return [exact]
  const end = page.slice(page.lastIndexOf('-') + 1).toLowerCase()
  if (uuid.test(page) || end.length < shortest) return []
  return entries.filter((entry) => code(entry).endsWith(end))
}

export function findPage(page: string, entries: Entry[]) {
  const found = findPages(page, entries)
  return found.length === 1 ? found[0] : undefined
}
