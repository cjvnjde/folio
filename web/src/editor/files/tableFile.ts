import { diff } from '@codemirror/merge'
import { errorMessage } from '../../lib/errors'
import { applyChanges, inverse, moveChanges, readTable, type Change, type Table } from './csv'

interface Options {
  /** The columns are separated by tabs. */
  tabs: boolean
  /** Changes the newest text of the file. A table without it can only be read. */
  save?: (change: (text: string) => string) => Promise<void>
  onError?: (message: string) => void
}

const mostSteps = 200

/**
 * A table file on the page. A change shows at once and is saved after those before it. What
 * comes from elsewhere shows as soon as nothing here is being typed or saved.
 */
export class TableFile {
  table: Table
  // The newest text in the vault, as far as this page knows.
  private known: string
  private saving = 0
  // Saves and closes the cell that someone types in. Gives what opens it again.
  private leaveCell?: () => () => void
  /** Waits until all changes are saved. */
  saved = Promise.resolve()
  private done: Change[][] = []
  private undone: Change[][] = []
  private readonly listeners = new Set<() => void>()

  constructor(
    text: string,
    private readonly options: Options,
  ) {
    this.known = text
    this.table = readTable(text, options.tabs)
  }

  get editable() {
    return !!this.options.save
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  current = () => this.table

  private set(text: string) {
    this.table = readTable(text, this.options.tabs)
    for (const listener of this.listeners) listener()
  }

  /** Shows a version of the file that came from elsewhere. */
  show(text: string) {
    this.known = text
    this.settle()
  }

  /**
   * Says that someone types in a cell, which has to stay where it is until `leave` saves and
   * closes it. That gives what opens it again. Without `leave`, no cell is open any more.
   */
  hold(leave?: () => () => void) {
    this.leaveCell = leave
    this.settle()
  }

  /** Saves what is typed in an open cell too, and waits until all is saved. */
  finish() {
    this.leaveCell?.()()
    return this.saved
  }

  private settle() {
    if (this.saving || this.leaveCell || this.known === this.table.text) return
    // The steps back are for the text that was here.
    this.done = []
    this.undone = []
    this.set(this.known)
  }

  change(changes: Change[]) {
    if (!changes.length) return
    this.done = [...this.done.slice(-mostSteps), this.apply(changes)]
    this.undone = []
  }
  /** Makes a change that comes from elsewhere, but can be undone here. Waits until it is saved. */
  replace(edit: (text: string) => string) {
    // The open cell can be in another row afterwards.
    const openAgain = this.leaveCell?.()
    try {
      const { text } = this.table
      const next = edit(text)
      this.change(
        diff(text, next).map(({ fromA, toA, fromB, toB }) => ({
          from: fromA,
          to: toA,
          text: next.slice(fromB, toB),
        })),
      )
    } finally {
      openAgain?.()
    }
    return this.saved
  }
  undo() {
    const step = this.done.pop()
    if (step) this.undone.push(this.apply(step))
  }
  redo() {
    const step = this.undone.pop()
    if (step) this.done.push(this.apply(step))
  }

  // Gives what takes the changes back.
  private apply(changes: Change[]) {
    const before = this.table
    this.set(applyChanges(before.text, changes))
    this.saving++
    this.saved = this.saved.then(() => this.store(before, changes))
    return inverse(before.text, changes)
  }

  private async store(before: Table, changes: Change[]) {
    const { save, onError } = this.options
    try {
      let result = before.text
      await save!((now) => {
        this.known = now
        const moved = moveChanges(changes, before, now)
        if (!moved) throw new Error('This place in the table changed elsewhere. Your change is not saved.')
        return (result = applyChanges(now, moved))
      })
      this.known = result
    } catch (error) {
      onError?.(errorMessage(error))
    }
    this.saving--
    this.settle()
  }
}
