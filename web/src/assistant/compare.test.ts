import { expect, it } from 'vitest'
import { passagesOf } from './compare'

// Removed words are in [], added ones in {}. A line for each passage.
const show = (before: string, after: string) =>
  passagesOf({ before, after }).map((parts) =>
    parts
      .map(({ text, kind }) => (kind === 'removed' ? `[${text}]` : kind === 'added' ? `{${text}}` : text))
      .join(''),
  )

it('marks the words that differ, and leaves out the lines that stay', () => {
  expect(show('Before nine, the museum.', 'Before 9, the museum.')).toEqual(['Before [nine]{9}, the museum.'])
  expect(show('# A\n\nOne cat.\n\nSame.\n\nTwo.', '# A\n\nOne dog.\n\nSame.\n\nTwo.\n\nThree.')).toEqual([
    'One [cat]{dog}.',
    '{Three.}',
  ])
  expect(show('Gone.\n\nStays.', 'Stays.')).toEqual(['[Gone.]'])
})

it('puts a new text below the old one when nothing is left of it', () => {
  expect(show('Bring a coat.', 'Pack light!')).toEqual(['[Bring a coat.]{Pack light!}'])
})

it('shows no passage for new spacing between lines', () => {
  expect(show('One\nTwo', 'One\n\nTwo\n')).toEqual([])
})

it('shortens what stays the same in a long paragraph', () => {
  const same = 'Some words that stay. '.repeat(20)
  const [passage, ...others] = show(`${same}Old end. ${same}Bye.`, `${same}New end. ${same}Ciao.`)
  expect(others).toEqual([])
  expect(passage).toMatch(/^… .{30,60}\[Old\]\{New\} end\. .{30,60}…\s.{30,60}\[Bye\]\{Ciao\}\.$/)
})

it('takes no long time for two long texts with nothing in common', () => {
  const text = (word: string) => Array.from({ length: 6000 }, (_, i) => `${word} ${i * 7}`).join('\n')
  const start = performance.now()
  expect(passagesOf({ before: text('one'), after: text('two') }).length).toBeGreaterThan(0)
  expect(performance.now() - start).toBeLessThan(1000)
})
