import type { Entry } from '../api'
import { oneForm } from '../lib/text'
import { keepsBlanks } from './noteFolders'
import { basename, dirname, join } from './paths'
import { label, splitTitle } from './titles'

/**
 * The note that makes its folder a project. The assistant always knows the project notes
 * of all folders around a note. internal/templates has the same rule.
 */
const projectNote = 'Project.md'

export const isProject = (entry: Pick<Entry, 'kind' | 'path'>) =>
  entry.kind === 'note' &&
  !keepsBlanks(entry.path) &&
  splitTitle(label(entry)).title.trim().toLowerCase() === 'project'

/** Where the project note of a folder goes, or nothing where notes have another purpose. */
export function projectPath(folder: string) {
  const path = join(folder, projectNote)
  return keepsBlanks(path) ? undefined : path
}

/** The project note of the folder itself, which makes it a project. */
export const projectOf = (entries: Entry[], folder: string) =>
  entries.find((entry) => !entry.deleted && isProject(entry) && dirname(entry.path) === folder)

/**
 * The project notes that hold for a folder or file: the root, all folders around it, and
 * the folder itself, widest first. Matches Projects in internal/templates/projects.go.
 */
export function projectsAround(entries: Entry[], target: string) {
  const inside = `${oneForm(target)}/`
  return entries
    .filter((entry) => {
      if (entry.deleted || !isProject(entry)) return false
      const folder = dirname(entry.path)
      return !folder || inside.startsWith(`${oneForm(folder)}/`)
    })
    .toSorted((a, b) => a.path.split('/').length - b.path.split('/').length)
}

/**
 * The icon and the title of a note where it stands without its folder. A project note has
 * the name of its folder there, as there can be many.
 */
export function standalone(entry: Entry) {
  const name = splitTitle(label(entry))
  const folder = isProject(entry) && basename(dirname(entry.path))
  return folder ? { ...name, title: folder } : name
}
