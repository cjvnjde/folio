import { vi } from 'vitest'
import type { Document, Entry, Thread } from '../api'
import type { LayoutEdit } from '../editor/types'
import type { Patch } from '../markdown/passages'
import type { News } from '../sync/types'
import { Book } from './run/book'
import type { AssistantProps } from './state/types'

// What the tests of the assistant share.

export const file = (path: string, fields: Partial<Entry> = {}): Entry => ({
  id: path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'folder',
  revision: 1,
  size: 1,
  hash: path,
  ...fields,
})

export const note = (text: string, fields: Partial<Document> = {}): Document => ({
  ...file('Page.md', { id: 'page', size: text.length }),
  text,
  threads: [],
  ...fields,
})

/** The workspace around an open note. Its vault keeps the comments that are saved. */
export function workspace(doc = note('hello world'), entries: Entry[] = [doc], session: object = {}) {
  const vault = {
    doc,
    entries,
    online: true,
    checked: true,
    flush: vi.fn(async () => {}),
    sync: vi.fn(async () => {}),
    read: vi.fn(async () => vault.doc),
    create: vi.fn(async () => {}),
    assetURL: vi.fn(async () => ''),
    watch: vi.fn((_what: News, _heard: () => void) => () => {}),
    thread: vi.fn(async (thread: Thread) => {
      const others = vault.doc.threads.filter((t) => t.id !== thread.id)
      vault.doc = { ...vault.doc, threads: [...others, thread] }
    }),
  }
  const editor = {
    getText: () => vault.doc.text,
    getSelection: () => null,
    apply: vi.fn(
      (_base: string, _patches: Patch[], _sizes?: LayoutEdit[], _applied?: (patches: Patch[]) => void) =>
        true,
    ),
    applyLayout: vi.fn(() => true),
    formats: () => [],
    coordsAt: () => null,
    highlightPassages: vi.fn(),
    jump: vi.fn(),
    focus: vi.fn(),
    watchLayout: () => () => {},
  }
  const options = {
    session: {
      trusted: false,
      uploadLimit: 1e6,
      assets: '',
      ai: {
        configured: true,
        endpoint: 'example.org',
        model: 'server',
        models: { server: ['low'], other: ['low', 'high'], fast: [] },
        imageModel: '',
        imageModels: [],
      },
      ...session,
    },
    preferences: { enabled: true },
    vault,
    recentNotes: entries.filter((entry) => entry.id !== doc.id && entry.kind === 'note'),
    tasks: { list: [], known: true, zone: '', askFirst: false },
    editor: { current: editor },
    selection: null,
    rect: null,
    chatHost: null,
    commentsHost: null,
    minimized: false,
    setMinimized: vi.fn(),
    chatBeside: false,
    chatCovered: false,
    showChat: vi.fn(),
    hideChat: vi.fn(),
    moveChat: vi.fn(),
    setChatHeight: vi.fn(),
    removeChat: vi.fn(),
    showComments: vi.fn(),
    hideComments: vi.fn(),
    onUnsent: vi.fn(),
    onNoteChat: vi.fn(),
    onNews: vi.fn(),
    workHost: null,
    goToChat: vi.fn(),
    onLink: vi.fn(),
    onTag: vi.fn(),
    onError: vi.fn(),
  } as unknown as AssistantProps
  return { doc, vault, editor, options, book: new Book(options) }
}
