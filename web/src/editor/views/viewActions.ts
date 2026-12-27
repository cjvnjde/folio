import type { Document } from '../../api'
import { errorMessage } from '../../lib/errors'
import { storedValue, withoutProperty, withProperty, withTask, type Value } from '../../markdown/noteChanges'
import { notify } from '../../ui/Toasts'
import { availableName, dirname, entryAt } from '../../vault/paths'
import { newNote } from '../../vault/templates'
import type { EditorProps } from '../types'
import { items, sameTag, typeFor, type OtherNotes, type Summaries, type ViewRow } from './views'
import { ofNote, type ViewSettings } from './viewSettings'

/** What a view needs of the editor. Without a way to change notes it only shows them. */
export type ViewProps = Pick<EditorProps, 'entries' | 'read' | 'onLink'> &
  Partial<Pick<EditorProps, 'editNote' | 'createNote' | 'assetURL' | 'onError'>> & {
    doc: Pick<Document, 'id' | 'path' | 'text'>
    /** Draws all of it at once for a PDF, and hears what that takes. */
    wait?: (task: Promise<unknown>) => void
  }

/** What a row is called in a message. */
export const rowName = ({ task, data }: ViewRow) => `“${task ? task.label : data.get('note')}”`

/** The changes that a view makes in other notes. Each one can be undone from the message about it. */
export function viewActions(props: () => ViewProps, others: OtherNotes) {
  let last: (() => void) | undefined

  async function change(
    { entry: { id } }: ViewRow,
    title: string,
    run: (text: string) => string,
    back: (after: string, before: string) => (text: string) => string,
    changed?: () => void,
  ) {
    const { editNote, onError } = props()
    if (!editNote) return
    try {
      const { before, after } = await editNote(id, run)
      if (before !== after) changed?.()
      others.changed(id, after)
      if (before === after) return
      const undo = async () => {
        last = undefined
        // The keyboard can undo it too.
        close()
        try {
          const undone = await editNote(id, (text) => (text === after ? before : back(after, before)(text)))
          others.changed(id, undone.after)
        } catch (error) {
          others.changed(id)
          onError?.(errorMessage(error))
        }
      }
      last = () => void undo()
      const close = notify(title, last)
    } catch (error) {
      // It shows what is there now.
      others.changed(id)
      onError?.(errorMessage(error))
    }
  }

  const actions = {
    /** `changed` runs before the view is drawn with the new value. */
    setValue(
      row: ViewRow,
      name: string,
      value: Value,
      title = `Changed ${name} of ${rowName(row)}`,
      changed?: () => void,
    ) {
      const { fields, types, tags } = row.summary
      const seen: Value =
        name === 'tags'
          ? { type: 'List', value: tags }
          : { type: types.get(name) ?? value.type, value: fields.get(name) ?? '' }
      return change(
        row,
        title,
        (text) => withProperty(text, name, seen.value, value),
        (after, before) => (text) => {
          const now = storedValue(after, name)?.value ?? ''
          return storedValue(before, name)
            ? withProperty(text, name, now, seen)
            : withoutProperty(text, name, now)
        },
        changed,
      )
    },
    tick(row: ViewRow, done: boolean) {
      const task = row.task!
      return change(
        row,
        `${rowName(row)} is ${done ? 'done' : 'open'}`,
        (text) => withTask(text, task, done),
        () => (text) => withTask(text, { ...task, done }, !done),
      )
    },
    /** Gives a row another value in place of one that it has, such as in another column of a board. */
    async move(
      row: ViewRow,
      name: string,
      from: string,
      to: string,
      notes: Summaries,
      title: string,
      changed?: () => void,
    ) {
      if (row.task && name === 'done') return actions.tick(row, to === 'true')
      const type = typeFor(notes, name, to, row)
      if (type !== 'List') return actions.setValue(row, name, { type, value: to }, title, changed)
      const { fields, tags } = row.summary
      const own = items((name === 'tags' ? tags : fields.get(name)) ?? '')
      // The note can spell the tag of its column in another way.
      const leaves = (one: string) => (name === 'tags' ? sameTag(one, from) : one === from)
      if (from && !own.some(leaves)) {
        others.changed(row.entry.id)
        return props().onError?.(`The tag “${from}” is in the text of ${rowName(row)}. Change it there.`)
      }
      const next = own.length ? own.map((one) => (leaves(one) ? to : one)) : []
      const value = [...new Set(from ? next : [...own, to])].filter(Boolean).join(', ')
      return actions.setValue(row, name, { type, value }, title, changed)
    },
    /**
     * Creates a note that the view shows: in its folder, with what its filters ask for, and
     * with more values of its own. It starts from the template of the folder. Tells whether it worked.
     */
    async create(
      name: string,
      { folder, filters, tasks }: ViewSettings,
      notes: Summaries,
      more: [string, Value][],
    ) {
      const { doc, entries, read, createNote, onError } = props()
      try {
        // It would be the name of a folder.
        if (name.includes('/')) throw new Error('A title cannot contain a slash.')
        const place = folder ? (entryAt(entries, folder)?.path ?? folder) : dirname(doc.path)
        const path = availableName(entries, place, name.trim() + '.md')
        let text = await newNote(path, name.trim(), entries, read)
        const wanted = [...filters].filter(([name]) => ofNote(name) && !tasks)
        const values = wanted.map(([name, value]): [string, Value] => {
          const text = String(value)
          const type = { number: 'Number', boolean: 'Checkbox', string: typeFor(notes, name, text) } as const
          return [name, { type: type[typeof value as keyof typeof type], value: text }]
        })
        for (const [name, { type, value }] of [...values, ...more]) {
          const before = storedValue(text, name)?.value ?? ''
          // A list has room for what the template, the filters and the column ask for.
          const own = type === 'List' && value ? items(before) : []
          const known = own.some((one) => (name === 'tags' ? sameTag(one, value) : one === value))
          text = withProperty(text, name, before, {
            type,
            value: known ? before : [...own, value].join(', '),
          })
        }
        await createNote!(path, 'note', text)
        return true
      } catch (error) {
        onError?.(errorMessage(error))
        return false
      }
    },
    /** Undoes the last change, if that is still to be undone. */
    undo() {
      const undone = !!last
      last?.()
      return undone
    },
  }
  return actions
}
export type ViewActions = ReturnType<typeof viewActions>
