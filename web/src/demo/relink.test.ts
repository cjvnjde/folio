import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { relink } from './relink'

const vault = (...paths: string[]): Entry[] =>
  paths.map((path, i) => ({
    id: String(i),
    path,
    kind: path.endsWith('.md') ? 'note' : 'asset',
    revision: 1,
    hash: '',
    size: 0,
  }))
const before = vault('A.md', 'Trips/B.md', 'Trips/wide view.png')
const after = vault('A.md', 'Old/C.md', 'Old/wide view.png')
const follow = (text: string) => relink(text, 'A.md', 'A.md', before, after)

it.each([
  ['[[B]]', '[[C]]'],
  ['[[Trips/B#Day one|the day]]', '[[C#Day one|the day]]'],
  ['[b](Trips/B.md#day-one)', '[b](Old/C.md#day-one)'],
  ['![](<Trips/wide view.png>)', '![](<Old/wide%20view.png>)'],
  ['[b][1]\n\n[1]: Trips/B.md "B"', '[b][1]\n\n[1]: Old/C.md "B"'],
])('corrects %s', (text, expected) => {
  expect(follow(text)).toBe(expected)
})

it.each(['`[[B]]`', '[[Missing]]', '[b](https://example.com/Trips/B.md)', '[a](A.md)', '[here](#part)'])(
  'leaves %s alone',
  (text) => {
    expect(follow(text)).toBe(text)
  },
)

it('keeps the links of a note that moved itself', () => {
  const moved = vault('Old/A.md', 'Trips/B.md')
  expect(relink('[b](Trips/B.md) [[B]]', 'A.md', 'Old/A.md', vault('A.md', 'Trips/B.md'), moved)).toBe(
    '[b](../Trips/B.md) [[B]]',
  )
})
