import { describe, expect, it } from 'vitest'
import { excerpt, plainText, snippet } from './plain'

it('keeps note previews readable without exposing YAML or Markdown syntax', () => {
  expect(
    excerpt(
      '---\r\nstatus: open\r\n---\n## **Plan** for [[Trips/Lake.md|the lake]]\n\n- [ ] Pack\n- [X] Book\n- Later',
    ),
  ).toBe('Plan for the lake\n☐ Pack\n☑ Book\n• Later')
  expect(excerpt('---\nstatus: open\n---\n')).toBe('Empty note')
})

it('leaves out the code of what a note draws', () => {
  const diagram = '```mermaid\nflowchart LR\n  A --> B\n```'
  const view = '~~~ folio-view\nlayout: board\n~~~'
  expect(excerpt(`# Loop\n${diagram}\nAlong the lake.\n\n${view}\n\n\`\`\`js\nwalk()\n\`\`\``)).toBe(
    'Loop\nAlong the lake.\nwalk()',
  )
  expect(excerpt(diagram)).toBe('Empty note')
})

it('cuts no emoji in half at the end of a preview', () => {
  expect(excerpt('a'.repeat(299) + '😀😀')).toBe('a'.repeat(299))
  // Most of what is read is an address that the preview leaves out.
  expect(excerpt(`[a](https://x.test/${'b'.repeat(1377)})😀😀`)).toBe('a😀')
})

describe('plain text', () => {
  it.each([
    ['> [!WARNING] Hot\n> Use *gloves*', 'Warning Hot\nUse gloves'],
    ['| Trail | Ascent |\n| --- | ---: |\n| North | **220** |\n|  |  |', 'Trail · Ascent\nNorth · 220'],
    [
      'See [the map](../Map.md "Map"), ![A lake](lake.png) and <https://example.com>',
      'See the map, A lake and https://example.com',
    ],
    ['[www.a.org](b.md), [me@a.org][1] and [www.a.org]', 'www.a.org, me@a.org and [www.a.org]'],
    [
      '[[Trips/Lake.md#Boats]], [[#Next steps]] and ![[assets/lake.png|300]]',
      'Lake#Boats, Next steps and lake.png',
    ],
    ['| Map |\n| --- |\n| ![[lake.png\\|300]] |', 'Map\nlake.png'],
    ['```js\nconst a = b ** c\n```\nand `x_y_z`', 'const a = b ** c\nand x_y_z'],
    ['<details><summary>More</summary>\n\nInside ==this==[^1]\n\n</details>', 'More\nInside this'],
    ['[] Call\n[x] Pay\n\n- [] Pack', '☐ Call\n☑ Pay\n☐ Pack'],
    ['1. First\n2. a\\*b, list[0] and 2 * 3 * 4', '1. First\n2. a*b, list[0] and 2 * 3 * 4'],
  ])('reads %j as text', (source, text) => {
    expect(plainText(source)).toBe(text)
  })
})

describe('snippets', () => {
  it.each([
    ['ing** the boat\n## Next', 'ing the boat Next'],
    ['and **bold wor', 'and bold wor'],
    ['ake.md) is near [the map](../Ma', 'is near the map'],
    ['lake]] and [[Trips/Lak', 'lake and Lak'],
    ['the lake](Lake.md) or `code', 'the lake or code'],
    ['…of the lake](Lake.md) and [the old…', '…of the lake and the old…'],
    ['--- | --- |\n| North | 220 |\n| So', 'North · 220 So'],
    ['…up the hill | **220** m |', '…up the hill · 220 m'],
    ['…Budget.md`. See [the plan](a.md) and `b.md`', '…Budget.md. See the plan and b.md'],
  ])('tidies the cut edges of %j', (source, text) => {
    expect(snippet(source)).toBe(text)
  })

  it.each([
    ['Read [the guide](https://example.com/docs)\nfirst', 'Read the guide (https://example.com/docs) first'],
    ['![](assets/example.com.png) and **bold**', '(assets/example.com.png) and bold'],
    ['[[Sites/example.com|my site]], [[Lake]]', 'my site (Sites/example.com), Lake'],
    ['…guide](https://example.com/docs) and [more](b.md)', '…guide (https://example.com/docs) and more'],
    ['**Bold** <!-- example.com -->', 'Bold <!-- example.com -->'],
  ])('shows of %j what holds the query', (source, text) => {
    expect(snippet(source, /example\.com/i)).toBe(text)
  })
  it('shows only the words when they hold the query, and never nothing', () => {
    expect(snippet('Read [the guide](https://example.com/docs)\nfirst', /guide/i)).toBe(
      'Read the guide first',
    )
    expect(snippet('---')).toBe('---')
  })
})
