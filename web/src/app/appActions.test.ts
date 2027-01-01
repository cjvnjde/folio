import { describe, expect, it, vi } from 'vitest'
import type { Document, Entry, OpenFile, UIAction } from '../api'
import type { EditorHandle } from '../editor/types'
import type { Vault } from '../sync/types'
import { lineOffset, locateQuote, runUIActions, type AppActionEnv } from './appActions'
import type { Panels } from './usePanels'

function makeEnv(overrides: Partial<AppActionEnv> = {}) {
  const entries: Entry[] = [
    { id: 'main', path: 'Main.md', kind: 'note', revision: 1, size: 10, hash: 'a' },
    { id: 'pancakes', path: 'Recipes/Pancakes.md', kind: 'note', revision: 1, size: 40, hash: 'b' },
    { id: 'lease', path: 'Docs/Lease.pdf', kind: 'asset', revision: 1, size: 100, hash: 'c' },
    { id: 'photo', path: 'photo.png', kind: 'asset', revision: 1, size: 50, hash: 'd' },
    { id: 'recipes', path: 'Recipes', kind: 'folder', revision: 0, size: 0, hash: '' },
  ]
  const doc: Document = {
    ...entries[0],
    text: '# Main\nAlpha\nBeta\nAlpha again',
    threads: [],
  }
  const editorFind = vi.fn()
  const editorOpenFile = vi.fn(() => true)
  const editorHandle = {
    getText: vi.fn(() => doc.text),
    find: editorFind,
    openFile: editorOpenFile,
  } as unknown as EditorHandle
  const panels: Panels = {
    tree: true,
    showTree: vi.fn(),
    side: null,
    showSide: vi.fn(),
    outline: false,
    showOutline: vi.fn(),
    makeRoom: vi.fn(),
    closeSheet: vi.fn(),
    closeTop: vi.fn(() => false),
  }
  const vault = {
    entries,
    doc,
    at: vi.fn((path: string) => entries.find((e) => !e.deleted && e.path === path)),
    read: vi.fn(async (id: string): Promise<Document> => {
      if (id === 'pancakes')
        return {
          ...entries[1],
          text: '# Pancakes\nFlour\n## Toppings\nMaple syrup',
          threads: [],
        }
      return doc
    }),
  } as unknown as Vault
  let currentFile: OpenFile | undefined
  const env: AppActionEnv = {
    vault,
    doc,
    item: doc,
    editor: { current: editorHandle },
    panels,
    update: vi.fn(),
    open: vi.fn(async () => true),
    openBeside: vi.fn(async () => true),
    reveal: vi.fn(),
    showChat: vi.fn(),
    newChat: vi.fn(async () => {}),
    showChatPanel: vi.fn(),
    showHistory: vi.fn(),
    placeChat: vi.fn(),
    openSettings: vi.fn(),
    openTrash: vi.fn(),
    openSearch: vi.fn(),
    openList: vi.fn(),
    closeDialog: vi.fn(),
    openFileNow: vi.fn(() => currentFile),
    leaveOpenFile: vi.fn(async () => {
      currentFile = undefined
      return true
    }),
    findInOpenFile: vi.fn(),
    exportNotePdf: vi.fn(),
    ...overrides,
  }
  return {
    env,
    editorFind,
    editorOpenFile,
    panels,
    vault,
    entries,
    setOpenFile: (file?: OpenFile) => {
      currentFile = file
    },
  }
}

describe('lineOffset and locateQuote', () => {
  it('computes 1-based line offsets and clamps past the end', () => {
    const text = 'one\ntwo\nthree'
    expect(lineOffset(text, 1)).toBe(0)
    expect(lineOffset(text, 2)).toBe(4)
    expect(lineOffset(text, 3)).toBe(8)
    expect(lineOffset(text, 99)).toBe(8)
  })

  it('locates exact and repeated quotes closest to a hint', () => {
    const text = 'alpha beta alpha gamma alpha'
    expect(locateQuote(text, 'alpha')).toEqual({ from: 0, to: 5 })
    expect(locateQuote(text, 'alpha', 11)).toEqual({ from: 11, to: 16 })
    expect(locateQuote(text, 'alpha', 20)).toEqual({ from: 23, to: 28 })
    expect(locateQuote(text, 'missing')).toBeUndefined()
  })
})

describe('runUIActions', () => {
  it('opens another note beside the chat with heading, line, quote, comment, and find', async () => {
    const { env, editorFind } = makeEnv()
    const chat = { id: 'c1', documentId: 'main' }

    await runUIActions(
      [{ entryId: 'pancakes', path: 'Recipes/Pancakes.md', heading: 'Toppings', find: 'syrup' }],
      env,
      chat,
    )
    expect(env.openBeside).toHaveBeenCalledWith(
      'pancakes',
      { anchor: 'Toppings', to: undefined, find: 'syrup', focus: false },
      chat,
    )
    // Find was carried into openBeside, not fired separately on the old editor.
    expect(editorFind).not.toHaveBeenCalled()

    await runUIActions([{ entryId: 'pancakes', quote: 'Maple syrup' }], env, chat)
    expect(env.openBeside).toHaveBeenLastCalledWith(
      'pancakes',
      { anchor: 29, to: 40, find: undefined, focus: false },
      chat,
    )

    await runUIActions([{ entryId: 'pancakes', line: 2 }], env)
    expect(env.open).toHaveBeenLastCalledWith('pancakes', {
      anchor: 11,
      to: undefined,
      find: undefined,
      focus: true,
    })

    await runUIActions([{ entryId: 'pancakes', comment: 't-1' }], env, chat)
    expect(env.openBeside).toHaveBeenLastCalledWith(
      'pancakes',
      { anchor: 'comment-t-1', to: undefined, find: undefined, focus: false },
      chat,
    )
  })

  it('closes a covering file when returning to the open note, and opens newly created notes by path', async () => {
    const { env, entries, setOpenFile } = makeEnv()
    setOpenFile({ id: 'lease', page: 2 })

    await runUIActions([{ entryId: 'main', path: 'Main.md' }], env)
    expect(env.leaveOpenFile).toHaveBeenCalledOnce()
    expect(env.open).toHaveBeenCalledWith('main', {
      anchor: undefined,
      to: undefined,
      find: undefined,
      focus: true,
    })

    entries.push({ id: 'fresh-id', path: 'New.md', kind: 'note', revision: 0, size: 3, hash: 'z' })
    await runUIActions([{ path: 'New.md' }], env, { id: 'c1' })
    expect(env.openBeside).toHaveBeenCalledWith(
      'fresh-id',
      { anchor: undefined, to: undefined, find: undefined, focus: false },
      { id: 'c1' },
    )
  })

  it('opens PDFs over an open note and images or standalone files beside the chat', async () => {
    const { env, editorOpenFile } = makeEnv()
    const chat = { id: 'c1', documentId: 'main' }

    await runUIActions([{ entryId: 'lease', page: 4, quote: 'deposit', find: 'rent' }], env, chat)
    expect(editorOpenFile).toHaveBeenCalledWith('lease', {
      page: 4,
      words: 'deposit',
      place: undefined,
      find: 'rent',
    })

    // Images have no fullKind overlay, so they open beside the chat on their own page.
    await runUIActions([{ entryId: 'photo' }], env, chat)
    expect(env.openBeside).toHaveBeenCalledWith('photo', { anchor: undefined, place: undefined }, chat)

    // Without an open note (standalone chat), a PDF also opens beside the chat.
    const standalone = makeEnv({ doc: null, item: undefined })
    await runUIActions([{ entryId: 'lease', page: 3, quote: 'clause' }], standalone.env, { id: 'c2' })
    expect(standalone.env.openBeside).toHaveBeenCalledWith(
      'lease',
      { anchor: 'page=3', place: { words: 'clause', place: undefined, find: undefined } },
      { id: 'c2' },
    )
  })

  it('handles folders, chats, dialogs, panels, layout, preferences, find and PDF export', async () => {
    const { env, editorFind, panels, setOpenFile } = makeEnv()
    const chat = { id: 'c1', documentId: 'main' }

    const actions: UIAction[] = [
      {
        theme: 'dark',
        fontSize: 18,
        contentWidth: 'wide',
        revealMarkup: true,
        invisibles: true,
        spelling: false,
        source: true,
        sidebar: false,
        outline: true,
        panel: 'backlinks',
        chatPlace: 'beside',
      },
      { path: 'Recipes', folder: true },
      { chat: 'old-chat', chatDocumentId: 'pancakes' },
      { chat: 'new' },
      { dialog: 'settings', section: 'Models' },
      { dialog: 'search', section: '#cooking' },
      { dialog: 'search', section: 'pancakes' },
      { dialog: 'trash' },
      { dialog: 'tasks' },
      { dialog: 'skills' },
      { dialog: 'none' },
      { find: 'Alpha' },
      { exportPdf: true },
    ]
    await runUIActions(actions, env, chat)

    expect(env.update).toHaveBeenCalledWith({
      theme: 'dark',
      fontSize: 18,
      contentWidth: 'wide',
      revealMarkup: true,
      invisibles: true,
      spelling: false,
      source: true,
    })
    expect(panels.showTree).toHaveBeenCalledWith(false)
    expect(panels.showOutline).toHaveBeenCalledWith(true)
    expect(panels.showSide).toHaveBeenCalledWith('Backlinks')
    expect(env.placeChat).toHaveBeenCalledWith('beside', chat)
    expect(env.reveal).toHaveBeenCalledWith('Recipes')
    expect(env.showChat).toHaveBeenCalledWith({ id: 'old-chat', documentId: 'pancakes', folder: undefined })
    expect(env.newChat).toHaveBeenCalledOnce()
    expect(env.openSettings).toHaveBeenCalledWith('Models')
    expect(env.openSearch).toHaveBeenCalledWith('cooking')
    expect(env.openSearch).toHaveBeenCalledWith(undefined, 'pancakes')
    expect(env.openTrash).toHaveBeenCalledOnce()
    expect(vi.mocked(env.openList).mock.calls).toEqual([['tasks'], ['skills']])
    expect(env.closeDialog).toHaveBeenCalledOnce()
    expect(editorFind).toHaveBeenCalledWith('Alpha')
    expect(env.exportNotePdf).toHaveBeenCalledWith(expect.objectContaining({ id: 'main' }))

    // When a file covers the note, bare Find searches inside the open file.
    setOpenFile({ id: 'lease', page: 1 })
    await runUIActions([{ find: 'clause' }], env, chat)
    expect(env.findInOpenFile).toHaveBeenCalledWith('clause')
  })

  it('goes back to the first note by its own text, not by that of the note in between', async () => {
    const { env } = makeEnv()
    const other = { getText: () => 'Another\nnote\nwith other lines' } as unknown as EditorHandle
    vi.mocked(env.openBeside).mockImplementation(async () => {
      env.editor.current = other
      return true
    })
    const actions = [
      { entryId: 'pancakes' },
      { entryId: 'main', line: 3 },
      { entryId: 'main', exportPdf: true },
    ]
    await runUIActions(actions, env, { id: 'c1', documentId: 'main' })
    expect(env.open).toHaveBeenCalledWith('main', expect.objectContaining({ anchor: 13 }))
    expect(env.exportNotePdf).toHaveBeenCalledWith(expect.objectContaining({ text: env.doc!.text }))
  })

  it('exports a newly opened note using vault.read rather than the previously open note', async () => {
    const { env } = makeEnv()
    await runUIActions([{ entryId: 'pancakes', exportPdf: true }], env, { id: 'c1', documentId: 'main' })
    expect(env.exportNotePdf).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'pancakes', path: 'Recipes/Pancakes.md' }),
    )
  })
})
