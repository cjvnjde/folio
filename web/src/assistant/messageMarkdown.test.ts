// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { renderPartial } from './messageMarkdown'

function partial(text: string) {
  const host = document.createElement('div')
  host.replaceChildren(renderPartial(text))
  return host.textContent.trim()
}

it.each([
  [
    'a source',
    'Calm [Berg (2019)](a/Berg%20one.pdf#page=1 "At two lakes (B, C), \\"calm\\" [here]") until ten.',
  ],
  [
    'a cell',
    '| Paper | Calm |\n| --- | --- |\n| Berg | early [Berg](a%20b.pdf "At two lakes") |\n| Lind | late |',
  ],
  ['two links', 'First [A](a.pdf "one"), then **[B](https://b.org/x_(y))** and [C](<c d.pdf>).'],
  ['a picture', 'Look: ![A lake](https://x.org/a%20b.png "Lake") nice.'],
  ['links of notes', 'See [[Alpine escape|the trip]], [[Plan#goals]] and ![[lake.png]].'],
])('shows only the name of %s at any moment', (_, answer) => {
  // The name in brackets can turn out to be ordinary text, so it stays until the next character.
  const raw = /\]\(|\[\[|%20|"|<|\[[^\]]*$/
  const seen = Array.from(answer, (_, i) => partial(answer.slice(0, i + 1)))
  expect(seen.filter((text) => raw.test(text))).toEqual([])
})

it.each([
  ['The interval [0, 1) is half open', 'The interval [0, 1) is half open'],
  ['As [1] says, and [A](my file.pdf) too', 'As [1] says, and [A](my file.pdf) too'],
  ['The energy is \\[ E = mc', 'The energy is [ E = mc'],
  ['Use `a[0](b` and `[[ -f x`', 'Use a[0](b and [[ -f x'],
  ['```js\na[0](b "c', 'a[0](b "c'],
])('leaves brackets alone that begin no link: %s', (answer, text) => {
  expect(partial(answer)).toBe(text)
})
