import { useMemo } from 'react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { projectOf, projectPath, projectsAround } from '../../vault/projects'
import type { AssistantProps } from '../state/types'

/** The project notes that hold in the folder of a chat, and how to make it a project if it is none. */
export function useProject({ vault, openBeside, onError }: AssistantProps, folder?: Entry) {
  const { entries } = vault
  const projects = useMemo(() => (folder ? projectsAround(entries, folder.path) : []), [entries, folder])
  const own = folder && projectOf(projects, folder.path)
  const path = folder && !own ? projectPath(folder.path) : undefined
  async function make() {
    try {
      openBeside((await vault.create(path!, 'note', '')).id)
    } catch (error) {
      onError(errorMessage(error))
    }
  }
  return { projects, own, make: path ? make : undefined }
}
