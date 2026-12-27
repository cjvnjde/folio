import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { dragLink, linkTarget, missing, nameFor, resolve } from './links'

it.each([
  ['Plan|the plan', 'Plan'],
  // The bar is escaped in a table.
  ['Work/Plan#next\\|the plan', 'Work/Plan#next'],
  ['R&amp;D', 'R&amp;D'],
])('reads where the wiki link [[%s]] leads', (written, target) => {
  expect(linkTarget(written, true)).toBe(target)
})

it.each([
  ['Plan.md', 'Plan.md'],
  ['<My plan.md>', 'My plan.md'],
  ['a\\_b\\(1\\).md', 'a_b(1).md'],
  ['R&amp;D.md', 'R&D.md'],
  ['caf&#233;&#xE9;.md', 'café' + 'é.md'],
  // An escape protects what follows it, and only punctuation can be escaped.
  ['R\\&amp;D.md', 'R&amp;D.md'],
  ['a\\b.md', 'a\\b.md'],
  ['a&other;b&c.md', 'a&other;b&c.md'],
  ['a&#9999999;.md', 'a\ufffd.md'],
])('reads where the link [](%s) leads', (written, target) => {
  expect(linkTarget(written, false)).toBe(target)
})

// A file from a Mac can have a "U" with a separate mark where people type one letter.
// src/sync/links.cases.json has more, for the server too.
const one = '\u00dcbung'
const two = 'U\u0308bung'
const entries = (...paths: string[]) => paths.map((path) => ({ id: path, path, kind: 'asset' }) as Entry)
const found = (target: string, wiki: boolean, files: Entry[]) =>
  resolve(target, wiki, 'docs/Page.md', files).map(({ path }) => path)

it.each([
  [one, two],
  [two, one],
])('finds the file of %j whose name has the accent in the form of %j', (written, saved) => {
  const files = entries(`docs/${saved}.md`, `Bilder/${saved}.png`)
  expect(found(written, true, files)).toEqual([`docs/${saved}.md`])
  expect(found(`${written}.png`, true, files)).toEqual([`Bilder/${saved}.png`])
  expect(found(`${written}.md#Plan`, false, files)).toEqual([`docs/${saved}.md`])
  expect(found(`../Bilder/${encodeURIComponent(written)}.png`, false, files)).toEqual([`Bilder/${saved}.png`])
  expect(missing(`../Bilder/${written}.png`, false, 'docs/Page.md', files)).toBe(false)
})

it('asks when files differ from a link only in the form of an accent, unless one is as written', () => {
  const files = entries('docs/\u00c5.png', 'docs/A\u030a.png')
  expect(found('\u212b.png', false, files)).toEqual(['docs/\u00c5.png', 'docs/A\u030a.png'])
  expect(found('\u212b.png', true, files)).toHaveLength(2)
  for (const { path } of files) expect(found('/' + path, false, files)).toEqual([path])
})

it('writes the name of a file as it is saved', () => {
  const [file, other] = entries(`a/${two}.png`, `b/${one}.png`)
  expect(dragLink(file, 'docs/Page.md', [file])).toBe(`![[${two}.png]]`)
  expect(dragLink(file, 'docs/Page.md', [file, other])).toBe(`![[${two}.png]]`)
})

it('writes a blank at the start or end of a name so that it counts', () => {
  const files = entries(' Lake.png', 'docs/ Day.png', 'Notes ')
  const links = files.map((file) => dragLink(file, 'docs/Page.md', files))
  expect(links).toEqual(['![[%20Lake.png]]', '![[docs/ Day.png]]', '[[Notes%20]]'])
  expect(found('Notes%20', true, files)).toEqual(['Notes '])
})

it('names a note when the text of its link is only the address', () => {
  const address = '../Films/Slow%20ones.md#Best'
  for (const text of ['../Films/Slow%20ones.md', 'Films/Slow ones.md', 'Slow%20ones.md', 'Slow ones.md'])
    expect(nameFor(text, address)).toBe('Slow ones')
  expect(nameFor('Scan%2C%20old.pdf', 'Scan%2C%20old.pdf#page=9')).toBe('Scan, old.pdf')
  expect(nameFor('100%.md', '100%.md')).toBe('100%')
  for (const text of ['Slow ones', 'ones.md', 'Films']) expect(nameFor(text, address)).toBeUndefined()
  expect(nameFor('https://a.example/b.md', 'https://a.example/b.md')).toBeUndefined()
})
