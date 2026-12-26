import { useSyncExternalStore } from 'react'
import type { FullView } from '../parts/fullView'
import { workspace } from '../text/presentation'

/** What the app gives the note that a file covers, as it is now. */
export const useNote = (page: FullView) =>
  useSyncExternalStore(page.follow, () => page.note.state.facet(workspace)!.props())

/** The Markdown of the note that a file covers. */
export const useNoteText = (page: FullView) => useSyncExternalStore(page.follow, () => page.note.state.doc)
