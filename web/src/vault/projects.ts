import type { Entry } from '../api'
import { keepsBlanks } from './noteFolders'
import { basename, dirname, join } from './paths'
import { label, splitTitle } from './titles'

/**
 * The note that makes its folder a project. The assistant always knows the project notes
 * of all folders around a note. internal/templates has the same rule.
 */
const projectNote = 'Project.md'

export const isProject = (entry: Entry) =>
  entry.kind === 'note' &&
  !keepsBlanks(entry.path) &&
  splitTitle(label(entry)).title.trim().toLowerCase() === 'project'

/** Where the project note of a folder goes, or nothing where notes have another purpose. */
export function projectPath(folder: string) {
  const path = join(folder, projectNote)
  return keepsBlanks(path) ? undefined : path
}

/** What a new project note asks for. */
export const projectText = `## Goal

{{What do you want to reach?}}

## How to work

{{What should the assistant always know or do here?}}

## Decisions

## Where we are
`

/**
 * The icon and the title of a note where it stands without its folder. A project note has
 * the name of its folder there, as there can be many.
 */
export function standalone(entry: Entry) {
  const name = splitTitle(label(entry))
  const folder = isProject(entry) && basename(dirname(entry.path))
  return folder ? { ...name, title: folder } : name
}
