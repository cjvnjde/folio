import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import { descriptionOf } from './descriptions'
import { firstPrompt, promptFolder, promptName, promptText, savedPrompts } from './prompts'

const entry = (path: string, fields: Partial<Entry> = {}): Entry => ({
  id: path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'folder',
  revision: 1,
  size: 1,
  hash: '',
  ...fields,
})

describe('finding saved prompts', () => {
  it('takes the notes in the folder and its subfolders by name', () => {
    const entries = [
      entry('Prompts'),
      entry('Prompts/Trip 10.md'),
      entry('Prompts/Work/standup.md'),
      entry('Prompts/Trip 9.md'),
      entry('Prompts/Old.md', { deleted: true }),
      entry('Prompts/Scan.pdf', { kind: 'asset' }),
      entry('Prompts.md'),
      entry('Work/Prompts/Review.md'),
      entry('Templates/Trip.md'),
    ]
    expect(savedPrompts(entries).map(({ path }) => path)).toEqual([
      'Prompts/Work/standup.md',
      'Prompts/Trip 9.md',
      'Prompts/Trip 10.md',
    ])
  })

  it('finds the folder however it is written, and knows where a new one goes', () => {
    expect(savedPrompts([entry('prompts/a.md')])).toHaveLength(1)
    expect(promptFolder([entry('prompts')])).toBe('prompts')
    expect(promptFolder([entry('prompts', { deleted: true })])).toBe('Prompts')
    expect(promptFolder([])).toBe('Prompts')
  })
})

describe('reading a saved prompt', () => {
  it('keeps its properties out of the message', () => {
    const text =
      '\uFEFF---\ndescription: "Short: and friendly"\ntags: [mail]\n---\n\nReply in {{Language}}.\n\n- Be kind\n\n'
    expect(descriptionOf(text)).toBe('Short: and friendly')
    expect(promptText(text, 'Prompts/Mail.md', 'Home.md')).toBe('Reply in {{Language}}.\n\n- Be kind')
  })

  it('does without properties', () => {
    expect(descriptionOf('Reply.')).toBe('')
    expect(promptText('Reply.\n', 'Prompts/Mail.md', 'Home.md')).toBe('Reply.')
    expect(promptText('---\ndescription: Nothing yet\n---\n', 'Prompts/Mail.md', 'Home.md')).toBe('')
  })

  it('points its links at the same notes from the page of the chat', () => {
    expect(promptText('As in [the rules](../Work/Rules.md).', 'Prompts/Mail.md', 'Trips/Porto.md')).toBe(
      'As in [the rules](../Work/Rules.md).',
    )
    expect(promptText('As in [the rules](Rules.md).', 'Prompts/Mail.md', 'Trips/Porto.md')).toBe(
      'As in [the rules](../Prompts/Rules.md).',
    )
  })

  it('has a first one that shows a blank and a description', () => {
    expect(descriptionOf(firstPrompt)).not.toBe('')
    expect(promptText(firstPrompt, 'Prompts/A.md', 'B.md')).toMatch(/^Summarize .*\{\{.+\}\}/)
  })
})

it.each([
  ['make a table of this page', 'Make a table of this page'],
  ['\n## **Plan** the week.\nWith care', 'Plan the week'],
  ['Compare {{Selection}} with A/B, which "one"?', 'Compare with A B, which one'],
  ['Reply to this mail. Keep it short.', 'Reply to this mail'],
  ['Hi! Which v2.1 page is this?', 'Hi! Which v2.1 page is this'],
  [
    'Summarize everything that happened in the meetings of this week',
    'Summarize everything that happened in',
  ],
  ['x'.repeat(60), 'X' + 'x'.repeat(39)],
  // Never half of a character, which no file can have in its name.
  ['計'.repeat(39) + '👍 and more', '計'.repeat(39)],
  ['{{Selection}}', 'Prompt'],
  ['...', 'Prompt'],
])('names a prompt after its first words: %j', (text, name) => {
  expect(promptName(text)).toBe(name)
})
