import { expect, it } from 'vitest'
import { webAddress } from './linkEditor'

const files = new Set(['notes.app', 'report.pdf'])
const address = (target: string) => webAddress(target, (path) => files.has(path))

it('completes a bare web address', () => {
  expect(address('example.com')).toBe('https://example.com')
  expect(address('www.example.org/a/b?c=1#d')).toBe('https://www.example.org/a/b?c=1#d')
  expect(address('example.com:8080/x')).toBe('https://example.com:8080/x')
})

it('keeps paths, files, anchors and complete addresses', () => {
  for (const target of [
    'note.md',
    'folder/note.md',
    'folder/example.com',
    'notes.app',
    'report.pdf',
    'Some note',
    '#heading',
    'https://example.com',
    'mailto:me@example.com',
    '../example.com',
  ])
    expect(address(target)).toBe(target)
})
