// What is typed in a field of its own, such as a cell of a table, a property or a footnote,
// reaches the note when that field closes. A page that goes away closes nothing.

interface Field {
  save: () => void
  /** The note as it would be with the text of a field that stays open. */
  text?: () => string | undefined
}
const fields = new Set<Field>()

/**
 * Saves such a text while the page or the note can still be left. This also counts a page that is
 * out of sight, because a phone can end it there without another event. A field that has to stay
 * open there gives the text of the note with its own instead, for the safety copy.
 */
export function onLeave(save: () => void, signal: AbortSignal, text?: Field['text']) {
  const field = { save, text }
  fields.add(field)
  signal.addEventListener('abort', () => fields.delete(field), { once: true })
}

/**
 * Has all of them saved. What saves the note or opens another one when the page is left calls it
 * first, because the fields can't listen themselves: Chrome runs the listeners of the window in
 * the order they came, also those with `capture`.
 */
export function leaveFields(hidden = false) {
  for (const field of [...fields]) {
    if (hidden && field.text) continue
    try {
      field.save()
    } catch (error) {
      // The others and the note are saved nevertheless.
      console.error(error)
    }
  }
}

/** The note with what is typed in a field that stays open while the page is out of sight. */
export function openText() {
  for (const { text } of fields) {
    const typed = text?.()
    if (typed !== undefined) return typed
  }
}
