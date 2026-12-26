import { expect, it } from 'vitest'
import { groupTags, hasTag, matchTags, typedTag, validTag, withoutNotes } from './tags'
import { noteTags } from './noteTags'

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

it('finds the tag that is typed, and gives up at once when something follows a long one', () => {
  const typed = (text: string) => typedTag.exec(text)?.[0]
  expect(typed('see #trip/hik')).toBe('#trip/hik')
  expect(typed('see \\#trip/')).toBe('\\#trip/')
  expect(typed('a #')).toBe('#')
  expect(typed('#日本語-2_a')).toBe('#日本語-2_a')
  expect(typed('#trip done')).toBeUndefined()
  const start = performance.now()
  expect(
    typed('- [ ] call the bank #someday-maybe/personal-finance/accounts-and-cards today'),
  ).toBeUndefined()
  expect(performance.now() - start).toBeLessThan(200)
})

it('takes a tag in another form of its accents for the same one', () => {
  const [one, two] = ['\u00dcbung', 'U\u0308bung']
  const tags = groupTags([
    { name: two + '/Montag', notes: ['a'] },
    { name: one, notes: ['b', 'c'] },
    { name: two, notes: ['d'] },
  ])
  expect(tags).toEqual([
    { name: one, notes: ['a', 'b', 'c', 'd'] },
    { name: two + '/Montag', notes: ['a'] },
  ])
  for (const typed of [one, two, '\u00fcb', 'u\u0308b']) expect(matchTags(tags, typed)).toHaveLength(2)
  expect(hasTag(two + '/Montag', '\u00fcbung')).toBe(true)
  expect(hasTag(one, two)).toBe(true)
  // The capital letter has no form in one.
  expect(hasTag('\u01f0', 'J\u030c')).toBe(true)
  expect(hasTag(two, 'U')).toBe(false)
})
