import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { isProject, projectOf, projectPath, projectsAround, standalone } from './projects'

const entry = (path: string, kind: Entry['kind'] = 'note'): Entry => ({
  id: path,
  path,
  kind,
  revision: 1,
  size: 1,
  hash: '',
})

it('knows a project note by its name, with or without an icon', () => {
  for (const path of ['Thesis/Project.md', 'Thesis/project.md', 'Thesis/🎓 Project.md', 'Project.md'])
    expect(isProject(entry(path)), path).toBe(true)
  for (const path of [
    'Thesis/Project plan.md',
    'Project/Notes.md',
    'Templates/Project.md',
    'skills/Work/Project.md',
    'automations/Project.md',
  ])
    expect(isProject(entry(path)), path).toBe(false)
  expect(isProject(entry('Thesis/Project', 'folder'))).toBe(false)
})

it('makes no projects of templates, skills and automations', () => {
  expect(projectPath('Science/Thesis')).toBe('Science/Thesis/Project.md')
  expect(projectPath('Templates')).toBeUndefined()
  expect(projectPath('Skills/Work')).toBeUndefined()
  expect(projectPath('Automations')).toBeUndefined()
})

it('calls a project note by its folder where the folder does not show', () => {
  expect(standalone(entry('Science/Thesis/🎓 Project.md'))).toEqual({ icon: '🎓', title: 'Thesis' })
  expect(standalone(entry('Project.md'))).toEqual({ icon: '', title: 'Project' })
  expect(standalone(entry('Science/🧪 Results.md'))).toEqual({ icon: '🧪', title: 'Results' })
})

it('collects ancestor and folder project notes widest first', () => {
  const entries = [
    entry('Science/Thesis/🎓 Project.md'),
    entry('Project.md'),
    entry('Trips/Project.md'),
    entry('Science/Project.md'),
    { ...entry('Science/Thesis/Sub/Project.md'), deleted: true },
  ]
  expect(projectsAround(entries, 'Science/Thesis').map(({ path }) => path)).toEqual([
    'Project.md',
    'Science/Project.md',
    'Science/Thesis/🎓 Project.md',
  ])
})

it('finds the project note of a folder itself, not of one around it', () => {
  const own = entry('Science/Thesis/🎓 Project.md')
  const deleted = { ...entry('Science/Lab/Project.md'), deleted: true }
  const entries = [entry('Science/Project.md'), deleted, own]
  expect(projectOf(entries, 'Science/Thesis')).toBe(own)
  expect(projectOf(entries, 'Science/Lab')).toBeUndefined()
})
