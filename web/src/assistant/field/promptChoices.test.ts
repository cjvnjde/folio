import { expect, it, vi } from 'vitest'
import type { ChatInfo } from '../../api'
import {
  chatChoices,
  closestFirst,
  commandChoices,
  fileChoices,
  fileFinder,
  matching,
  skillChoices,
} from './promptChoices'
import { modelInUse } from '../state/models'
import { file, workspace } from '../testing'
import type { ListedSkill } from './useSkills'

const paths = (files: { path: string }[]) => files.map((f) => f.path)

it('finds a file in spite of a typing mistake, but only what an "@" names exactly', () => {
  const files = [file('Travel/Lisbon.md'), file('Recipes.md')]
  expect(paths(fileFinder(files, false)('lisbom', new Set()))).toEqual(['Travel/Lisbon.md'])
  expect(fileFinder(files, true)('lisbom', new Set())).toEqual([])
  expect(paths(fileFinder(files, true)('LISBON', new Set()))).toEqual(['Travel/Lisbon.md'])
})

it('finds a file whose name has its accents in another form', () => {
  const files = [file('Zu\u0308rich.md'), file('Recipes.md')]
  expect(paths(fileFinder(files, true)('z\u00fcri', new Set()))).toEqual(['Zu\u0308rich.md'])
})

it('puts the names that start with what follows an "@" first', () => {
  const files = [file('Plans/Trip.md'), file('Garden plan.md'), file('Plan.md')]
  expect(paths(fileFinder(files, true)('plan', new Set()))).toEqual([
    'Plan.md',
    'Garden plan.md',
    'Plans/Trip.md',
  ])
})

it('puts a folder after the files whose name fits as well, and before what is in it', () => {
  const files = [
    file('Films', { kind: 'folder' }),
    file('Films/Oslo.md'),
    file('Films.pdf', { kind: 'asset' }),
    file('Films to see.md'),
  ]
  expect(paths(fileFinder(files, true)('films', new Set()))).toEqual([
    'Films to see.md',
    'Films.pdf',
    'Films',
    'Films/Oslo.md',
  ])
})

const chat = (title: string, fields: Partial<ChatInfo> = {}): ChatInfo => ({
  id: title,
  title,
  at: new Date().toISOString(),
  ...fields,
})
const labels = (choices: { label: string }[]) => choices.map(({ label }) => label)

it('offers the last chats, or those with what is typed in their name or that of their note', () => {
  const entries = [file('Trips/Lake.md')]
  const chats = [
    chat('Slow films', { running: true }),
    chat('Which boat?', { documentId: 'Trips/Lake.md' }),
    chat('Bread'),
    chat('Old lake'),
  ]
  const find = (query: string) => chatChoices(chats, query, entries, vi.fn())
  expect(find('').map(({ label, hint, works }) => [label, hint, !!works])).toEqual([
    ['Slow films', 'Today', true],
    ['Which boat?', 'Lake · Today', false],
    ['Bread', 'Today', false],
  ])
  expect(labels(find('LAKE'))).toEqual(['Which boat?', 'Old lake'])
  expect(find('trips')).toEqual([])
  // Ordinary words with an "@".
  expect(find(' ')).toEqual([])
})

it('puts a chat below the files that match as well, and above those that match less', () => {
  const files = [
    file('Film.md'),
    file('Film.pdf', { kind: 'asset' }),
    file('Slow films.md'),
    file('Films/Oslo.md'),
  ]
  const chats = [chat('Film'), chat('Film ideas'), chat('A film'), chat('Microfilm')]
  const ranked = (query: string) =>
    labels(
      closestFirst(
        fileChoices(fileFinder(files, true)(query, new Set()), vi.fn()),
        chatChoices(chats, query, files, vi.fn()),
        query,
      ),
    )
  expect(ranked('film')).toEqual([
    'Film',
    'Film.pdf',
    'Film',
    'Film ideas',
    'Slow films',
    'A film',
    'Microfilm',
    'Oslo',
  ])
  expect(ranked('film i')).toEqual(['Film ideas'])
})

it('puts what the owner hid after all other files and chats', () => {
  const files = [file('Film.md'), file('A slow film.md'), file('Recipes.md')]
  const hides = ({ path }: { path: string }) => path === 'Film.md'
  const find = fileFinder(files, true, hides)
  expect(paths(find('', new Set()))).toEqual(['A slow film.md', 'Recipes.md', 'Film.md'])
  const found = fileChoices(find('film', new Set()), vi.fn(), hides)
  const ranked = closestFirst(found, chatChoices([chat('Microfilm')], 'film', files, vi.fn()), 'film')
  expect(ranked.map(({ label, hidden }) => [label, !!hidden])).toEqual([
    ['A slow film', false],
    ['Microfilm', false],
    ['Film', true],
  ])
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
  const actions = { open: vi.fn(), upload: vi.fn(), newChat: vi.fn() }
  const labels = (model: string, room: boolean, files: boolean, configured = true) => {
    const use = modelInUse(options, { text: '', model })
    return commandChoices({ room, files, model: configured ? { ai, use } : undefined }, actions).map(
      (c) => c.label,
    )
  }
  expect(labels('server', true, true)).toEqual(['From vault', 'From device', 'Model', 'Effort', 'New chat'])
  expect(labels('fast', true, false)).toEqual(['From device', 'Model', 'New chat'])
  expect(labels('server', false, true, false)).toEqual(['New chat'])
  // A comment starts no chat.
  const { open, upload } = actions
  expect(commandChoices({ room: true, files: true }, { open, upload }).map((c) => c.label)).toEqual([
    'From vault',
    'From device',
  ])
})

it('finds a command by its name, an alias, or the start of its hint', () => {
  const choice = (label: string, hint: string, aliases?: string[]) => ({
    icon: vi.fn() as never,
    label,
    hint,
    aliases,
    choose() {},
  })
  const commands = [
    choice('From device', 'Upload to vault and attach', ['file']),
    choice('Model', 'openai/gpt'),
    choice('Effort', 'Default', ['thinking']),
    choice('New chat', 'Start fresh', ['clear']),
  ]
  const labels = (query: string, hints?: boolean) => matching(commands, query, hints).map((c) => c.label)
  expect(labels('CHAT', true)).toEqual(['New chat'])
  expect(labels('open', true)).toEqual(['Model'])
  expect(labels('fresh', true)).toEqual([])
  expect(labels('open')).toEqual([])
  expect(labels('file', true)).toEqual(['From device'])
  expect(labels('FILE', true)).toEqual(['From device'])
  expect(labels('clear', true)).toEqual(['New chat'])
  expect(labels('think', true)).toEqual(['Effort'])
  expect(labels('thinking', true)).toEqual(['Effort'])
  // Aliases match from the start, not inside a word.
  expect(labels('ear', true)).toEqual([])
  expect(labels('king', true)).toEqual([])
})

it('finds skills directly under "/" without a /skills command, ranking in-scope skills first', () => {
  const skill = (
    path: string,
    { description = '', folders = [] as string[], manual = false } = {},
  ): ListedSkill => {
    const isFolder = /\/skill\.md$/i.test(path)
    const dir = isFolder ? path.slice(0, path.lastIndexOf('/')) : ''
    const name = isFolder ? dir.slice('Skills/'.length) : path.slice('Skills/'.length).replace(/\.md$/i, '')
    const title = name.split('/').at(-1)!
    return {
      skill: { entry: file(path), name, title, dir, files: [] },
      meta: { description, folders, manual },
    }
  }
  const skills = [
    skill('Skills/Mail reply.md', { description: 'Short and kind', folders: ['Personal'] }),
    skill('Skills/Review.md'),
    skill('Skills/Work/Review.md', { folders: ['Work'] }),
    skill('Skills/Weekly review.md', { description: 'Friday wrap-up' }),
  ]
  const insert = vi.fn()
  const find = (query: string, active: string[] = ['Work/Notes.md']) =>
    skillChoices(skills, query, active, insert)
  const labels = (query: string) => find(query).map((c) => c.label)
  // In-scope and global skills come before out-of-scope folder skills.
  expect(labels('')).toEqual(['Review', 'Review', 'Weekly review', 'Mail reply'])
  // No synthetic /skills command alias.
  expect(labels('skills')).toEqual([])
  expect(labels('review')).toEqual(['Review', 'Review', 'Weekly review'])
  expect(labels('mail reply')).toEqual(['Mail reply'])
  expect(labels('wrap-up')).toEqual(['Weekly review'])
  expect(labels('mlrp')).toEqual([])
  expect(find('').map((c) => c.hint)).toEqual([undefined, 'Work', 'Friday wrap-up', 'Short and kind'])
  // A line sets skills apart from the commands above.
  expect(find('review').map((c) => c.apart)).toEqual([true, false, false])
  find('review')[1].choose()
  expect(insert).toHaveBeenCalledWith(skills[2].skill)
})
