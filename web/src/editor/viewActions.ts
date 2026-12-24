import { errorMessage } from '../lib/errors'
import { storedValue, withProperty, withTask, type Value } from '../markdown/noteChanges'
import { notify } from '../ui/Toasts'
import type { EditorProps } from './types'
import type { OtherNotes, ViewRow } from './views'

/** What a view needs of the editor. Without a way to change notes it only shows them. */
export type ViewProps = Pick<EditorProps, 'doc' | 'entries' | 'read' | 'onLink'> &
  Partial<Pick<EditorProps, 'editNote' | 'onError'>>

/** What a row is called in a message. */
export const rowName = ({ task, data }: ViewRow) => `“${task ? task.label : data.get('note')}”`

/** The changes that a view makes in other notes. Each one can be undone from the message about it. */
export function viewActions(props: () => ViewProps, others: OtherNotes) {
  let last: (() => void) | undefined

  async function change(
    { entry: { id } }: ViewRow,
    title: string,
    run: (text: string) => string,
    back: (after: string) => (text: string) => string,
  ) {
    const { editNote, onError } = props()
    if (!editNote) return
    try {
      const { before, after } = await editNote(id, run)
      others.changed(id, after)
      if (before === after) return
      const undo = async () => {
        last = undefined
        try {
          const undone = await editNote(id, (text) => (text === after ? before : back(after)(text)))
          others.changed(id, undone.after)
        } catch (error) {
          others.changed(id)
          onError?.(errorMessage(error))
        }
      }
      last = () => void undo()
      notify(title, last)
    } catch (error) {
      // It shows what is there now.
      others.changed(id)
      onError?.(errorMessage(error))
    }
  }

  return {
    setValue(row: ViewRow, name: string, value: Value, title = `Changed ${name} of ${rowName(row)}`) {
      const { fields, types, tags } = row.summary
      const seen: Value =
        name === 'tags'
          ? { type: 'List', value: tags }
          : { type: types.get(name) ?? value.type, value: fields.get(name) ?? '' }
      return change(
        row,
        title,
        (text) => withProperty(text, name, seen.value, value),
        (after) => (text) => withProperty(text, name, storedValue(after, name)?.value ?? '', seen),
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
    /** Undoes the last change, if that is still to be undone. */
    undo() {
      last?.()
      return !!last
    },
  }
}
export type ViewActions = ReturnType<typeof viewActions>
