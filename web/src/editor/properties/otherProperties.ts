import type { EditorView } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import { workspace } from '../text/presentation'
import { namesOf, offered, typeOf, type Summaries } from '../views/views'
import { ofNote } from '../views/viewSettings'
import { instructions } from '../marks/serverNames'
import type { Field, PropertyType } from '../../markdown/properties'
import { containing } from '../../ui/SuggestField'
import { folded } from '../../lib/text'
import { automationNotes, keepsBlanks, skillNotes, templateNotes } from '../../vault/noteFolders'
import { spelling } from '../../vault/noteSpelling'
import { iconFolder } from '../../vault/paths'

/**
 * The properties that mean something to Folio itself. They are offered before any note has them,
 * but only where they do something.
 */
function special(path: string) {
  const everywhere = ['tags', 'description', instructions, spelling]
  if (templateNotes.has(path)) return ['folder', ...everywhere]
  if (skillNotes.has(path)) return ['folder', 'manual', 'servers', ...everywhere]
  if (automationNotes.has(path)) return ['schedule', 'writes', 'servers', ...everywhere]
  return everywhere
}

/** The values of a list, without the one that is being typed at its end. */
function listed({ value }: Field, typed: string) {
  const all = value.split(',').map((one) => one.trim())
  const last = typed ? all.pop()! : ''
  return { all: all.filter(Boolean), last }
}

/** Puts a value that was chosen into a property, in place of what was typed of it. */
export const withValue = (row: Field, value: string, typed: string) =>
  row.type === 'List' ? [...listed(row, typed).all, value].join(', ') : value

/** What Folio and the properties of the other notes offer for those of this one. */
export function useOtherProperties(view: EditorView) {
  const own = special(view.state.facet(workspace)?.props().doc.path ?? '')
  const [notes, setNotes] = useState<Summaries>(() => new Map())
  const [tags, setTags] = useState<string[]>([])
  const reading = useRef<AbortController>(undefined)
  const stop = () => reading.current?.abort()
  useEffect(() => stop, [])
  /** The type of a property that means something to Folio, which can't read it with another one. */
  function ownType(name: string): PropertyType | undefined {
    if (name === 'tags') return 'List'
    if (name === spelling) return 'Checkbox'
    if (!own.includes(name)) return
    if (name === 'manual') return 'Checkbox'
    // A template is for one folder, and a skill can be for several.
    if (name === 'servers' || (name === 'folder' && own.includes('manual'))) return 'List'
  }
  return {
    /** Reads the notes. Nobody needs that before the table is in use. */
    read() {
      const around = view.state.facet(workspace)
      if (!around) return
      stop()
      const { signal } = (reading.current = new AbortController())
      const props = around.props()
      const failed = () => {} // The fields work without suggestions.
      around.others
        .read(props, { folder: '', tasks: false, tags: false }, signal)
        .then(({ notes }) => setNotes(notes), failed)
      props.tags(signal).then(({ tags }) => setTags(tags.map(({ name }) => name)), failed)
    },
    stop,
    /** The names that this note doesn't have yet. Those of Folio come first, so that they are seen. */
    names(taken: string[], typed: string) {
      const names = new Set([...own, ...namesOf(notes)])
      for (const name of taken) names.delete(name)
      return containing([...names], typed)
    },
    values(row: Field, typed: string) {
      const { name, type, value } = row
      if (name === 'folder' && own.includes('folder')) {
        const entries = view.state.facet(workspace)?.props().entries ?? []
        const folders = [
          '/',
          ...entries
            .filter(
              (entry) =>
                !entry.deleted &&
                entry.kind === 'folder' &&
                !keepsBlanks(entry.path + '/') &&
                entry.path !== 'assets' &&
                !entry.path.endsWith('/assets') &&
                !entry.path.includes('/assets/') &&
                entry.path !== iconFolder &&
                !entry.path.startsWith(`${iconFolder}/`),
            )
            .map((entry) => entry.path)
            .sort((a, b) => a.localeCompare(b)),
        ]
        const { all, last } = type === 'List' ? listed(row, typed) : { all: [], last: typed }
        const used = all.map(folded)
        return containing(folders, last).filter((one) => !used.includes(folded(one)))
      }
      if (name === 'servers' && own.includes('servers')) {
        const servers = (view.state.facet(workspace)?.props().servers ?? []).map(({ name }) => name)
        const { all, last } = type === 'List' ? listed(row, typed) : { all: [], last: typed }
        const used = all.map(folded)
        return containing(servers, last).filter((one) => !used.includes(folded(one)))
      }
      if (!ofNote(name)) return []
      const known = name === 'tags' ? tags : offered(notes, name, type)
      if (type !== 'List') return containing(known, typed).filter((one) => one !== value)
      const { all, last } = listed(row, typed)
      const used = all.map(folded)
      return containing(known, last).filter((one) => !used.includes(folded(one)))
    },
    ownType,
    typeOf: (name: string) => ownType(name) ?? typeOf(notes, name),
  }
}
