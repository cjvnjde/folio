import type { Entry } from '../../api'
import type { PropertyType } from '../../markdown/properties'
import { automationNotes, keepsBlanks, skillNotes, templateNotes } from '../../vault/noteFolders'
import { spelling } from '../../vault/noteSpelling'
import { keepsFiles } from '../../vault/paths'
import { instructions } from '../marks/serverNames'

/** What a property can have as its value, apart from what other notes have there. */
interface Known {
  entries: readonly Entry[]
  servers: string[]
  tags: string[]
}

interface FolioProperty {
  name: string
  /** Folio can't read it with another type. Without one, it gets the type that it has in other notes. */
  type?: PropertyType
  /** Offered in place of the values in other notes. */
  values?: (known: Known) => string[]
}

const folders = ({ entries }: Known) => [
  '/',
  ...entries
    .filter(
      ({ deleted, kind, path }) =>
        !deleted && kind === 'folder' && !keepsBlanks(path + '/') && !keepsFiles(path),
    )
    .map(({ path }) => path)
    .sort((a, b) => a.localeCompare(b)),
]

const servers: FolioProperty = { name: 'servers', type: 'List', values: (known) => known.servers }
const everywhere: FolioProperty[] = [
  { name: 'tags', type: 'List', values: (known) => known.tags },
  { name: 'description' },
  { name: instructions },
  { name: spelling, type: 'Checkbox' },
]
const inFolders: [{ has: (path: string) => boolean }, FolioProperty[]][] = [
  // A template is for one folder, and a skill can be for several.
  [templateNotes, [{ name: 'folder', values: folders }]],
  [
    skillNotes,
    [{ name: 'folder', type: 'List', values: folders }, { name: 'manual', type: 'Checkbox' }, servers],
  ],
  [automationNotes, [{ name: 'schedule' }, { name: 'writes' }, servers]],
]

/**
 * The properties that mean something to Folio itself in a note. They are offered before any note
 * has them, but only where they do something.
 */
export const folioProperties = (path: string): FolioProperty[] => [
  ...(inFolders.find(([notes]) => notes.has(path))?.[1] ?? []),
  ...everywhere,
]
