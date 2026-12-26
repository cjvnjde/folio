import type { EditorView } from '@codemirror/view'
import { useEffect, useRef, useState } from 'react'
import { workspace } from '../text/presentation'
import { namesOf, offered, typeOf, type Summaries } from '../views/views'
import { ofNote } from '../views/viewSettings'
import type { Field } from '../../markdown/properties'
import { containing } from '../../ui/SuggestField'
import { folded } from '../../lib/text'

/** The values of a list, without the one that is being typed at its end. */
function listed({ value }: Field, typed: string) {
  const all = value.split(',').map((one) => one.trim())
  const last = typed ? all.pop()! : ''
  return { all: all.filter(Boolean), last }
}

/** Puts a value that was chosen into a property, in place of what was typed of it. */
export const withValue = (row: Field, value: string, typed: string) =>
  row.type === 'List' ? [...listed(row, typed).all, value].join(', ') : value

/** What the properties of the other notes offer for those of this one. */
export function useOtherProperties(view: EditorView) {
  const [notes, setNotes] = useState<Summaries>(() => new Map())
  const [tags, setTags] = useState<string[]>([])
  const reading = useRef<AbortController>(undefined)
  const stop = () => reading.current?.abort()
  useEffect(() => stop, [])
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
    names(rows: Field[], typed: string) {
      const names = new Set(namesOf(notes))
      if (tags.length) names.add('tags')
      for (const { name } of rows) names.delete(name)
      return containing([...names], typed)
    },
    values(row: Field, typed: string) {
      const { name, type, value } = row
      if (!ofNote(name)) return []
      const known = name === 'tags' ? tags : offered(notes, name, type)
      if (type !== 'List') return containing(known, typed).filter((one) => one !== value)
      const { all, last } = listed(row, typed)
      const used = all.map(folded)
      return containing(known, last).filter((one) => !used.includes(folded(one)))
    },
    typeOf: (name: string) => typeOf(notes, name),
  }
}
