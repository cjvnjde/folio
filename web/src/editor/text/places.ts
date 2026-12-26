import type { ChangeDesc } from '@codemirror/state'

/** Remembers something about blocks of the note by where each of them starts. */
export class Places<T> {
  private values = new Map<number, T>()

  get(at: number) {
    return this.values.get(at)
  }
  set(at: number, value: T) {
    this.values.set(at, value)
  }
  delete(at: number) {
    this.values.delete(at)
  }
  /** Follows the blocks through an edit. Text inserted right before one moves it. */
  map(changes: ChangeDesc) {
    this.values = new Map(Array.from(this.values, ([at, value]) => [changes.mapPos(at, 1), value]))
  }
}
