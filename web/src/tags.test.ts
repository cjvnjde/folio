import { expect, it } from 'vitest'
import { LocalIndex } from './sync/index'
import { groupTags, hasTag, matchTags, validTag, withoutNotes } from './tags'
import { noteTags } from './noteTags'
import type { Document } from './api'

const names = (text: string) =>
  noteTags(text)
    .map((tag) => tag.name)
    .join(' ')

// internal/links/tags_test.go checks the same examples on the server.
it.each([
  ['#trip and #family', 'trip family'],
  ['see #trip/hiking, (#été) "#日本" #y1984', 'trip/hiking été 日本 y1984'],
  ['#1984 #12 #- # #/x a#b x/#c &#35; \\#no', ''],
  ['#2024-01 #trip/ #a_b #🌱green', '2024-01 trip a_b 🌱green'],
  ['#Trip #trip #TRIP', 'Trip'],
  ['## Plan #work\n\n- [ ] call #home\n> #quote\n> #second', 'work home quote second'],
  ['**#bold** ==#marked== _#soft_ x=#fff', 'bold marked soft_'],
  ['| a | b |\n| - | - |\n| #cell | x |', 'cell'],
  ['`#code` $x$\n\n```\n#fence\n```\n\n    #indented', ''],
  ['[a #label](x.md) ![#alt](x.png) [[Page#head]] [[#head]]', ''],
  ['[see #todo] https://example.com/#part <!-- #hidden --> %%#secret%%', 'todo'],
  ['---\ntags: [trip, "#family", two words, 7]\n---\n\nText #trip #new', 'trip family new'],
  ['---\ntags: one, two three\n---\n', 'one two three'],
  ['---\ntags:\n  - a/b\n  - c\n---\n', 'a/b c'],
  ["---\ntitle: '#no'\n---\n", ''],
])('finds the tags in %j', (text, expected) => expect(names(text)).toBe(expected))

it('points at the text in UTF-16, and at the first line for a property', () => {
  const text = '---\r\ntags: [trip]\r\n---\r\n\r\n  Zoë 🌱 went\r\nand #back'
  expect(noteTags(text)).toEqual([
    { name: 'trip', from: text.indexOf('  Zoë') },
    { name: 'back', from: text.indexOf('#back') },
  ])
})

it('checks a name as a whole', () => {
  expect(['trip', 'a/b', '2024-01', 'é🌱'].every(validTag)).toBe(true)
  expect(['', '12', 'a b', 'a//b', '/a', 'a/', '-', '#a'].some(validTag)).toBe(false)
})

it('groups spellings and nested tags, and matches parts of a name', () => {
  const tags = groupTags([
    { name: 'Trip', notes: ['a'] },
    { name: 'trip', notes: ['b', 'c'] },
    { name: 'trip/hiking', notes: ['c', 'd'] },
    { name: 'work/Home', notes: ['e'] },
    { name: 'hike', notes: ['a'] },
  ])
  expect(tags).toEqual([
    { name: 'hike', notes: ['a'] },
    { name: 'trip', notes: ['a', 'b', 'c', 'd'] },
    { name: 'trip/hiking', notes: ['c', 'd'] },
    { name: 'work', notes: ['e'] },
    { name: 'work/Home', notes: ['e'] },
  ])
  expect(matchTags(tags, 'HI').map((tag) => tag.name)).toEqual(['hike', 'trip/hiking'])
  expect(matchTags(tags, 'k').map((tag) => tag.name)).toEqual(['hike', 'trip/hiking', 'work', 'work/Home'])
  expect(withoutNotes(tags, new Set(['e', 'a'])).map((tag) => tag.name)).toEqual(['trip', 'trip/hiking'])
  expect(hasTag('Trip/Hiking', 'trip')).toBe(true)
  expect(hasTag('tripod', 'trip')).toBe(false)
})

it('finds tagged notes offline', () => {
  const doc = (id: string, text: string) => ({ id, path: `${id}.md`, kind: 'note', text }) as Document
  const docs = [doc('a', 'Pack\nthe bag #Trip'), doc('b', '#trip/hiking'), doc('c', 'Soup')]
  const index = new LocalIndex(docs)
  expect(index.tags(docs)).toEqual({
    tags: [
      { name: 'Trip', notes: ['a'] },
      { name: 'trip/hiking', notes: ['b'] },
    ],
    partial: false,
  })
  expect(index.withTag('trip', docs).hits).toEqual([
    { id: 'a', path: 'a.md', from: 13, excerpt: 'the bag #Trip' },
    { id: 'b', path: 'b.md', from: 0, excerpt: '#trip/hiking' },
  ])
  const line = 'walking '.repeat(20)
  const long = doc('e', `Before\r\n${line}#trip ${line}\r\nAfter`)
  const [{ excerpt }] = new LocalIndex([long]).withTag('trip', [long]).hits
  expect(excerpt).toMatch(/^…walking walking .*walking #trip walking [^\n]*$/)
  index.update(doc('b', 'Nothing'))
  expect(index.withTag('trip', [...docs, doc('d', '')]).partial).toBe(true)
})
