import { expect, it, vi } from 'vitest'
import { chatAddress, chatIn, findPage, findPages, pageAddress, pageIn } from './address'
import type { Entry } from '../api'

// In base 36 this ID ends in 4ps1ltx8nk3grre4fz7ua. TestLinksTo in
// internal/vault reads addresses of the same file.
const id = 'f57b28b8-61b5-42f3-bf0f-48a11f32b172'
const file = (path: string, fileId = id, kind: Entry['kind'] = 'note'): Entry => ({
  id: fileId,
  path,
  kind,
  hash: '',
  revision: 1,
  size: 0,
})
const later = (steps: bigint) =>
  (BigInt('0x' + id.replaceAll('-', '')) + steps).toString(16).padStart(32, '0')
const address = (path: string) => pageAddress(file(path), [])
const page = (path: string) => path.slice('/n/'.length)

it.each([
  ['Projects/Launch plan.md', '/n/launch-plan-4fz7ua'],
  ['Untitled (2).md', '/n/untitled-2-4fz7ua'],
  ['YouTube v1.2.md', '/n/youtube-v1-2-4fz7ua'],
  ['snake_case — name.md', '/n/snake-case-name-4fz7ua'],
  ['🚀 Ideas ✨.md', '/n/ideas-4fz7ua'],
  ['Übergröße.md', '/n/uebergroesse-4fz7ua'],
  ['План запуску.md', '/n/plan-zapusku-4fz7ua'],
  // Nothing in the name to spell with Latin letters.
  ['東京.md', '/n/4fz7ua'],
  ['🚀.md', '/n/4fz7ua'],
  ['???.md', '/n/4fz7ua'],
])('gives %s a readable address', (path, expected) => {
  expect(address(path)).toBe(expected)
  expect(findPage(page(expected), [file(path)])?.path).toBe(path)
})

it('ends a long name after a whole word', () => {
  expect(address('word '.repeat(30) + '.md')).toBe(`/n/${'word-'.repeat(12)}4fz7ua`)
  expect(address('a'.repeat(200) + '.md').length).toBeLessThan(80)
})

it('gives attachments an address with their extension', () => {
  const picture = file('assets/Wide view.png', id, 'asset')
  expect(pageAddress(picture, [picture])).toBe('/n/wide-view-png-4fz7ua')
})

it('finds a file by its ID in either form', () => {
  const plain = file('Plain.md', later(1n))
  const dashed = file('Dashed.md')
  for (const entry of [plain, dashed]) expect(findPage(entry.id, [plain, dashed])).toBe(entry)
})

it('finds a renamed file by an address with its old name', () => {
  const old = address('Launch plan.md')
  const renamed = file('Archive/Launch 2027.md')
  expect(findPage(page(old), [file('Launch plan.md', later(1n)), renamed])).toBe(renamed)
  expect(pageAddress(renamed, [renamed])).toBe('/n/launch-2027-4fz7ua')
})

it('finds files in Trash', () => {
  const trashed = { ...file('Launch plan.md'), deleted: true }
  expect(findPage('launch-plan-4fz7ua', [trashed])).toBe(trashed)
})

it('makes the codes longer when two files clash', () => {
  const first = file('Same name.md')
  const second = file('Other/Same name.md', later(36n ** 6n))
  const third = file('Third.md', later(1n))
  const entries = [first, second, third]
  expect(pageAddress(first, entries)).toBe('/n/same-name-e4fz7ua')
  expect(pageAddress(second, entries)).toBe('/n/same-name-f4fz7ua')
  expect(pageAddress(third, entries)).toBe('/n/third-4fz7ub')
  for (const entry of entries) expect(findPage(page(pageAddress(entry, entries)), entries)).toBe(entry)
  // A link from before the clash fits both, whatever its name says.
  expect(findPages('same-name-4fz7ua', entries)).toEqual([first, second])
  expect(findPage('same-name-4fz7ua', entries)).toBeUndefined()
  // A trashed file can come back, so it still counts.
  expect(pageAddress(first, [first, { ...second, deleted: true }])).toBe('/n/same-name-e4fz7ua')
})

it('does not take the end of a missing ID for a code', () => {
  const missing = '11111111-1111-4111-8111-' + '48a11f32b172'
  const digits = Array.from('48a11f32b172').reduce(
    (n, digit) => n * 36n + BigInt(parseInt(digit, 36)),
    36n ** 8n,
  )
  const other = file('Other.md', digits.toString(16).padStart(32, '0'))
  expect(findPage('48a11f32b172', [other])).toBe(other)
  expect(findPages(missing, [other])).toEqual([])
})

it.each(['', 'launch-plan', 'launch-plan-fz7ua', 'launch-plan-zzzzzz', 'launch-plan-4fz7ua-'])(
  'finds nothing for %j',
  (value) => expect(findPages(value, [file('Launch plan.md')])).toEqual([]),
)

it('keeps the plain ID of a file whose ID is not a UUID', () => {
  const imported = file('Imported.md', 'main-note')
  expect(pageAddress(imported, [imported])).toBe('/n/main-note')
  expect(findPage('main-note', [imported])).toBe(imported)
})

it('leaves folders out', () => {
  const note = file('Launch plan.md')
  const folder = file('Folder', later(36n ** 6n), 'folder')
  expect(pageAddress(note, [folder, note])).toBe('/n/launch-plan-4fz7ua')
  expect(findPage('launch-plan-4fz7ua', [folder, note])).toBe(note)
})

it('reads the page out of an address', () => {
  const read = (address: string) => pageIn(new URL(address, 'https://folio.test'))
  expect(read('/n/launch-plan-4fz7ua#part')).toBe('launch-plan-4fz7ua')
  expect(read('/?n=launch-plan-4fz7ua')).toBeUndefined()
})

it('keeps the page in the query on the website, which has one file only', async () => {
  vi.resetModules()
  vi.doMock('../lib/demo', () => ({ demo: true }))
  vi.stubEnv('BASE_URL', '/folio/demo/')
  const address = await import('./address')
  const note = file('Launch plan.md')
  expect(address.pageAddress(note, [note])).toBe('/folio/demo/?n=launch-plan-4fz7ua')
  const url = new URL(address.pageAddress(note, [note]) + '#part', 'https://folio.test')
  expect(address.pageIn(url)).toBe('launch-plan-4fz7ua')
  expect(address.pageIn(new URL(address.home, url))).toBeUndefined()
  vi.doUnmock('../lib/demo')
  vi.unstubAllEnvs()
})

it('gives a chat the page, also one of a note or folder', () => {
  for (const chat of [
    { id: 'c-1' },
    { id: 'c-1', documentId: 'n-1' },
    { id: 'c-1', documentId: 'f-1', folder: true },
  ]) {
    const address = chatAddress(chat)
    expect(address).toBe(
      chat.folder ? '/chat/c-1?folder=f-1' : chat.documentId ? '/chat/c-1?note=n-1' : '/chat/c-1',
    )
    expect(chatIn(new URL(address, 'http://localhost'))).toEqual({ documentId: undefined, ...chat })
  }
  expect(chatIn(new URL('http://localhost/n/plan'))).toBeUndefined()
})
