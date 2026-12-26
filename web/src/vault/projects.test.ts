import { expect, it } from 'vitest'
import type { Entry } from '../api'
import { isProject, projectPath, standalone } from './projects'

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
    'prompts/Work/Project.md',
  ])
    expect(isProject(entry(path)), path).toBe(false)
  expect(isProject(entry('Thesis/Project', 'folder'))).toBe(false)
})

it('makes no projects of templates and prompts', () => {
  expect(projectPath('Science/Thesis')).toBe('Science/Thesis/Project.md')
  expect(projectPath('Templates')).toBeUndefined()
  expect(projectPath('Prompts/Work')).toBeUndefined()
})

it('calls a project note by its folder where the folder does not show', () => {
  expect(standalone(entry('Science/Thesis/🎓 Project.md'))).toEqual({ icon: '🎓', title: 'Thesis' })
  expect(standalone(entry('Project.md'))).toEqual({ icon: '', title: 'Project' })
  expect(standalone(entry('Science/🧪 Results.md'))).toEqual({ icon: '🧪', title: 'Results' })
})
