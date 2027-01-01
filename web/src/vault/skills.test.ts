import { describe, expect, it } from 'vitest'
import type { Entry } from '../api'
import cases from './skills.cases.json'
import {
  automationEntries,
  automationFolder,
  skillAppliesTo,
  skillEntries,
  skillFolder,
  skillMeta,
} from './skills'

const entry = (path: string, fields: Partial<Entry> = {}): Entry => ({
  id: path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'folder',
  revision: 1,
  size: 1,
  hash: '',
  ...fields,
})

describe('discovering skills', () => {
  // The server has to pass these cases too, or it doesn't know a skill that the list offers.
  it.each(cases)('finds $about', ({ files, skills }) => {
    const found = skillEntries(
      files.map((path) => entry(path, { kind: /\.md$/i.test(path) ? 'note' : 'asset' })),
    ).map(({ name, title, dir, files }) => ({ name, title, dir, files: files.toSorted() }))
    expect(found).toHaveLength(skills.length)
    expect(found).toEqual(expect.arrayContaining(skills))
  })

  it('supports single-note skills, category subfolders, and folder skills with companions', () => {
    const entries = [
      entry('Skills'),
      entry('Skills/Meeting notes.md'),
      entry('Skills/Writing/Press release.md'),
      entry('Skills/Literature review'),
      entry('Skills/Literature review/SKILL.md'),
      entry('Skills/Literature review/references/PRISMA.md'),
      entry('Skills/Literature review/example.pdf', { kind: 'asset' }),
      entry('Skills/Old.md', { deleted: true }),
      entry('Skills/Loose.pdf', { kind: 'asset' }),
      entry('Skills.md'),
      entry('Work/Skills/Not a skill.md'),
      entry('Templates/Trip.md'),
    ]
    expect(skillEntries(entries).map(({ name, title, dir, files }) => ({ name, title, dir, files }))).toEqual(
      [
        {
          name: 'Literature review',
          title: 'Literature review',
          dir: 'Skills/Literature review',
          files: ['Skills/Literature review/example.pdf', 'Skills/Literature review/references/PRISMA.md'],
        },
        { name: 'Meeting notes', title: 'Meeting notes', dir: '', files: [] },
        { name: 'Writing/Press release', title: 'Press release', dir: '', files: [] },
      ],
    )
  })

  it('finds folders case-insensitively and falls back to defaults', () => {
    expect(skillFolder([entry('skills')])).toBe('skills')
    expect(skillFolder([entry('skills', { deleted: true })])).toBe('Skills')
    expect(skillFolder([])).toBe('Skills')
    expect(automationFolder([entry('automations')])).toBe('automations')
    expect(automationEntries([entry('automations/Daily.md')])).toHaveLength(1)
  })
})

describe('reading skill metadata and scope', () => {
  it('parses description, folders, manual flag, and servers', () => {
    const text =
      '---\ndescription: " Turn notes into minutes "\nfolder: [Work, Studies/Thesis]\nmanual: true\nservers: [Tracker, "@Linear"]\n---\n\nBody\n'
    expect(skillMeta(text)).toEqual({
      description: 'Turn notes into minutes',
      folders: ['Work', 'Studies/Thesis'],
      manual: true,
      servers: ['Tracker', 'Linear'],
    })
  })

  it('handles single folder string and defaults', () => {
    expect(skillMeta('---\nfolder: /Trips/\n---\nBody')).toEqual({
      description: '',
      folders: ['Trips'],
      manual: false,
      servers: [],
    })
    expect(skillMeta('Just text')).toEqual({
      description: '',
      folders: [],
      manual: false,
      servers: [],
    })
  })

  it('matches folder scope against note and folder paths', () => {
    expect(skillAppliesTo([], ['Any/Note.md'])).toBe(true)
    expect(skillAppliesTo(['/'], ['Any/Note.md'])).toBe(true)
    expect(skillAppliesTo(['Work', 'Studies/Thesis'], ['Work/Q1.md'])).toBe(true)
    expect(skillAppliesTo(['Work', 'Studies/Thesis'], ['studies/thesis/Ch1.md'])).toBe(true)
    expect(skillAppliesTo(['Work'], ['Workspace/Note.md'])).toBe(false)
    expect(skillAppliesTo(['Work'], [])).toBe(false)
  })
})
