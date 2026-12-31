import { expect, it } from 'vitest'
import { showsInNote, textLook } from './fileTypes'

it.each([
  ['a/trails.csv', 'table'],
  ['Trails.TSV', 'table'],
  ['notes.txt', 'text'],
  ['refs/library.bib', 'text'],
  ['refs/export.RIS', 'text'],
  ['styles/nature.csl', 'text'],
  ['notes/outline.org', 'text'],
  ['config.yaml', 'text'],
  ['Films/Alien.SRT', 'text'],
  ['talk.vtt', 'text'],
  ['src/main.rs', 'text'],
  ['build/Dockerfile', 'text'],
  ['Makefile', 'text'],
  ['my.makefile.zip', undefined],
  ['page.html', undefined],
  ['picture.svg', undefined],
  ['report.pdf', undefined],
  ['manuscript.docx', undefined],
  ['analysis.ipynb', undefined],
])('shows %s as %s', (path, look) => {
  expect(textLook({ path, size: 10 })).toBe(look)
})

it('does not read a very large file', () => {
  expect(textLook({ path: 'log.txt', size: 5 * 1024 ** 2 })).toBeUndefined()
  expect(showsInNote('log.txt')).toBe(true)
  expect(showsInNote('report.pdf')).toBe(false)
})
