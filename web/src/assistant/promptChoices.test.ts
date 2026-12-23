import { expect, it, vi } from 'vitest'
import { commandChoices, fileFinder, matching } from './promptChoices'
import { modelInUse } from './models'
import { file, workspace } from './testing'

const paths = (files: { path: string }[]) => files.map((f) => f.path)

it('finds a file in spite of a typing mistake, but only what an "@" names exactly', () => {
  const files = [file('Travel/Lisbon.md'), file('Recipes.md')]
  expect(paths(fileFinder(files, false)('lisbom', new Set()))).toEqual(['Travel/Lisbon.md'])
  expect(fileFinder(files, true)('lisbom', new Set())).toEqual([])
  expect(paths(fileFinder(files, true)('LISBON', new Set()))).toEqual(['Travel/Lisbon.md'])
})

it('does not offer a file for a long sentence that only starts with its path', () => {
  const path = 'Projects/Garden/Vegetables and herbs.md'
  expect(fileFinder([file(path)], true)(path + ' has the plan', new Set())).toEqual([])
})

it('offers a short list of files that the prompt does not have yet', () => {
  const files = Array.from({ length: 80 }, (_, i) => file(`${i}.md`))
  const found = fileFinder(files, false)('', new Set(['0.md']))
  expect(found).toHaveLength(50)
  expect(found[0].path).toBe('1.md')
})

it('offers only the commands a prompt has a use for', () => {
  const { options } = workspace()
  const { ai } = options.session
  const actions = { open: vi.fn(), upload: vi.fn(), compact: vi.fn(), newChat: vi.fn() }
  const labels = (model: string, room: boolean, files: boolean, configured = true, compact = false) => {
    const use = modelInUse(options, { text: '', model })
    return commandChoices({ ai: { ...ai, configured }, use, room, files, compact }, actions).map(
      (c) => c.label,
    )
  }
  expect(labels('server', true, true)).toEqual(['From vault', 'From device', 'Model', 'Effort', 'New chat'])
  expect(labels('fast', true, false)).toEqual(['From device', 'Model', 'New chat'])
  expect(labels('server', false, true, false)).toEqual(['New chat'])
  expect(labels('fast', false, false, true, true)).toEqual(['Model', 'Compact chat', 'New chat'])
})

it('finds a command by its name or by the start of its hint', () => {
  const choice = (label: string, hint: string) => ({ icon: vi.fn() as never, label, hint, choose() {} })
  const commands = [choice('Model', 'openai/gpt'), choice('New chat', 'Start fresh')]
  const labels = (query: string, hints?: boolean) => matching(commands, query, hints).map((c) => c.label)
  expect(labels('CHAT', true)).toEqual(['New chat'])
  expect(labels('open', true)).toEqual(['Model'])
  expect(labels('fresh', true)).toEqual([])
  expect(labels('open')).toEqual([])
})
