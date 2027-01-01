import type { EditorView } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import { workspace } from '../text/presentation'
import { namesOf, offered, typeOf, type Summaries } from '../views/views'
import { ofNote } from '../views/viewSettings'
import type { Field } from '../../markdown/properties'
import { containing } from '../../ui/SuggestField'
import { folded } from '../../lib/text'
import { folioProperties } from './folioProperties'

/** The values of a list, without the one that is being typed at its end. */
function listed({ value }: Field, typed: string) {
  const all = value.split(',').map((one) => one.trim())
  const last = typed ? all.pop()! : ''
  return { all: all.filter(Boolean), last }
}

/** Puts a value that was chosen into a property, in place of what was typed of it. */
export const withValue = (row: Field, value: string, typed: string) =>
  row.type === 'List' ? [...listed(row, typed).all, value].join(', ') : value

/** What to offer for a property: what it can be, without what it is already. */
function rest(known: string[], row: Field, typed: string) {
  if (row.type !== 'List') return containing(known, typed).filter((one) => one !== row.value)
  const { all, last } = listed(row, typed)
  const used = all.map(folded)
  return containing(known, last).filter((one) => !used.includes(folded(one)))
}

/** What Folio and the properties of the other notes offer for those of this one. */
export function useOtherProperties(view: EditorView) {
  const own = folioProperties(view.state.facet(workspace)?.props().doc.path ?? '')
  const [notes, setNotes] = useState<Summaries>(() => new Map())
  const [tags, setTags] = useState<string[]>([])
  const reading = useRef<AbortController>(undefined)
  const stop = () => reading.current?.abort()
  useEffect(() => stop, [])
  const inFolio = (name: string) => own.find((one) => one.name === name)
  /** The type of a property that means something to Folio, which can't read it with another one. */
  const ownType = (name: string) => inFolio(name)?.type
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
      const names = new Set([...own.map(({ name }) => name), ...namesOf(notes)])
      for (const name of taken) names.delete(name)
      return containing([...names], typed)
    },
    values(row: Field, typed: string) {
      const { name, type } = row
      const values = inFolio(name)?.values
      if (values) {
        const { entries = [], servers = [] } = view.state.facet(workspace)?.props() ?? {}
        return rest(values({ entries, servers: servers.map(({ name }) => name), tags }), row, typed)
      }
      return ofNote(name) ? rest(offered(notes, name, type), row, typed) : []
    },
    ownType,
    typeOf: (name: string) => ownType(name) ?? typeOf(notes, name),
  }
}
