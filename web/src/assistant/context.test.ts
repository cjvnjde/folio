import { expect, it, vi } from 'vitest'
import { parser } from '@lezer/markdown'
import type { Entry } from '../api'
import type { EditorHandle } from '../editor/types'
import type { Quoted } from '../markdown/passages'
import { validate } from './changes'
import {
  addPassage,
  attachments,
  codeAt,
  contextFiles,
  isThere,
  mentions,
  passageMentions,
  showPassage,
  startedName,
} from './context'

function file(path: string, kind: Entry['kind'] = 'asset'): Entry {
  return { id: path, kind, path, hash: '', revision: 1, size: 100 }
}

it('resolves whole paths with spaces, deduplicating context without dropping highlighted occurrences', () => {
  const index = contextFiles(
    [file('Research.md', 'note'), file('Research.md archive/Part 2.pdf'), file('src/App.tsx')],
    'current',
  )
  const text = 'Compare @Research.md archive/Part 2.pdf, @src/App.tsx and (@src/App.tsx).'
  const { ranges, ids } = mentions(text, index)
  expect([...ids]).toEqual(['Research.md archive/Part 2.pdf', 'src/App.tsx'])
  expect(ranges.map(({ from, to }) => text.slice(from, to))).toEqual([
    '@Research.md archive/Part 2.pdf',
    '@src/App.tsx',
    '@src/App.tsx',
  ])
})

it('continues a fenced prompt until its matching closing line, not at a shorter run or inline code', () => {
  const text = '````ts\nlet x = 1\n```\n\n````'
  const tree = parser.parse(text)
  expect(codeAt(tree, 6)).toBe('fence')
  expect(codeAt(tree, text.length - 5)).toBe('fence')
  expect(codeAt(tree, text.length)).toBeNull()
  expect(codeAt(parser.parse('```\n'), 4)).toBe('fence')
  expect(codeAt(parser.parse('`x`'), 2)).toBe('inline')
  expect(codeAt(parser.parse('`x`'), 3)).toBeNull()
})

it('keeps formatted context but never attaches files from code examples', () => {
  const index = contextFiles([file('Plan.md', 'note'), file('private.txt')], 'current')
  const text = '**@Plan.md** and `example @private.txt `\n```ts\n@private.txt\n```'
  expect([...mentions(text, index).ids]).toEqual(['Plan.md'])
})

it('knows a file also beside the quotes, dashes and marks of other languages', () => {
  const index = contextFiles([file('Plan.md', 'note'), file('Plan.md — old.md', 'note')], 'current')
  const named = (text: string) => mentions(text, index).ranges.map(({ entry }) => entry.path)
  for (const after of ['’s dates', '…', '—now', '–x', '»', '“', '。', '、', '）', '」'])
    expect([after, named(`@Plan.md${after}`)]).toEqual([after, ['Plan.md']])
  for (const before of ['„', '«', '»', '‘', '”', '—', '（', '「']) {
    expect([before, named(`Read ${before}@Plan.md`)]).toEqual([before, ['Plan.md']])
    expect([before, startedName(`Read ${before}@Pl`)]).toEqual([before, 'Pl'])
  }
  expect(named('@Plan.md — old.md…')).toEqual(['Plan.md — old.md'])
  expect(named('packages/@Plan.md and me@Plan.md')).toEqual([])
  expect(startedName('me@Pl')).toBeUndefined()
})

it('does not send files for emails, partially edited paths, or unavailable entries', () => {
  const index = contextFiles(
    [
      file('domain.md', 'note'),
      file('Current.md', 'note'),
      { ...file('gone.md', 'note'), deleted: true },
      file('large.png'),
      { ...file('oversize.png'), size: (2 << 20) + 1 },
      file('binary.exe'),
      file('assets/page-icons/current.png'),
      file('app/Dockerfile'),
    ],
    'Current.md',
  )
  const text = 'user@domain.md @Current.md @gone.md @large.png.bak @oversize.png @binary.exe\n@app/Dockerfile'
  expect([...mentions(text, index).ids]).toEqual(['oversize.png', 'binary.exe', 'app/Dockerfile'])
  expect([...mentions('@large.png', index).ids]).toEqual(['large.png'])
  expect([...mentions('@large.pn', index).ids]).toEqual([])
  expect([...mentions('@assets/page-icons/current.png', index).ids]).toEqual([])
})

it('offers large images, texts and PDFs on demand and keeps archives as links', () => {
  const index = contextFiles(
    [
      file('files/NestJS guide.zip'),
      file('notes.md', 'note'),
      file('small.pdf'),
      { ...file('big.png'), size: (2 << 20) + 1 },
      { ...file('book.pdf'), size: 64 << 20 },
      { ...file('scans.pdf'), size: (64 << 20) + 1 },
      { ...file('trails.csv'), size: 3 << 20 },
      { ...file('server.log'), size: 8 << 20 },
    ],
    'current',
  )
  const { ranges } = mentions(
    '@files/NestJS guide.zip @big.png @notes.md @small.pdf @big.png @book.pdf @scans.pdf @trails.csv @server.log',
    index,
  )
  const { autoIds, linkIds } = attachments(ranges)
  expect(autoIds).toEqual(['big.png', 'notes.md', 'small.pdf', 'book.pdf', 'trails.csv', 'server.log'])
  expect(linkIds).toEqual(['files/NestJS guide.zip', 'scans.pdf'])
})

it('keeps distinct targets for repeated words and restores the same numbers on undo', () => {
  const first = addPassage([], { from: 0, to: 4, quote: 'word' })
  const second = addPassage(first.passages, { from: 10, to: 14, quote: 'word' })
  expect(addPassage(second.passages, first.passage).passage).toBe(first.passage)
  const resolve = (prompt: string) => passageMentions(prompt, second.passages).map((r) => r.passage.from)
  const prompt = 'Replace @selection:2 using **@selection:1**.'
  expect(resolve(prompt)).toEqual([10, 0])
  expect(resolve(prompt.replace('@selection:2', ''))).toEqual([0])
  expect(resolve(prompt)).toEqual([10, 0])
  expect(resolve('a@selection:1 @selection:12 @selection:2b `@selection:1`')).toEqual([])
  const index = contextFiles([file('selection')], 'page')
  expect(mentions(prompt, index).ranges).toEqual([])
})

it('keeps the words of a file apart from those of the note, and shows them there', () => {
  const note = { from: 0, to: 4, quote: 'word' }
  const paper = { ...note, file: 'paper', page: 2 }
  const { passages } = addPassage(addPassage([], note).passages, paper)
  expect(passages).toEqual([
    { id: 1, ...note },
    { id: 2, ...paper },
  ])
  expect(addPassage(passages, { ...paper }).passage).toBe(passages[1])
  expect(addPassage(passages, { ...paper, page: 3 }).passage.id).toBe(3)
  // Nothing in the note can change what a file says.
  expect(passages.map((passage) => isThere('other text', passage))).toEqual([false, true])

  const editor = { getText: () => 'word', jump: vi.fn(), openFile: vi.fn(() => true) }
  const onError = vi.fn()
  const show = (passage: Quoted) => showPassage(editor as unknown as EditorHandle, passage, onError)
  show(passages[0])
  expect(editor.jump).toHaveBeenCalledWith(0, 4)
  show(passages[1])
  expect(editor.openFile).toHaveBeenCalledWith('paper', { page: 2, words: 'word' })
  expect(onError).not.toHaveBeenCalled()
  editor.openFile.mockReturnValue(false)
  show(passages[1])
  expect(onError).toHaveBeenLastCalledWith('This file is gone.')
  show({ ...note, quote: 'gone' })
  expect(onError).toHaveBeenLastCalledWith('This passage has changed since you selected it.')
})

it('rejects a proposal that crosses the unselected gap', () => {
  const text = 'word 🌱\r\n word'
  const ranges = [
    { from: 0, to: 4, quote: 'word' },
    { from: 10, to: 14, quote: 'word' },
  ]
  const edits = ranges.map(({ from, to, quote }) => ({ from, to, expected: quote, replacement: 'new' }))
  expect(validate(text, edits, ranges)).toHaveLength(2)
  expect(() => validate(text, [{ from: 0, to: 14, expected: text, replacement: 'new' }], ranges)).toThrow()
})

it('ignores indented Markdown examples in both file and passage references', () => {
  const index = contextFiles([file('Private.md', 'note')], 'current')
  const text = 'An example\n\n    @Private.md @selection:1\n\nContinue'
  expect(mentions(text, index).ranges).toEqual([])
  expect(passageMentions(text, [{ id: 1, from: 0, to: 1, quote: 'x' }])).toEqual([])
})
