import { bodyStart, properties, propertyPatches } from '../markdown/properties'

/** The property with which a note says that its spelling is not checked. */
export const spelling = 'spelling'

/** Whether the spelling of a note is checked, as far as the note itself is concerned. */
export function checksSpelling(text: string) {
  // Asked again after each keystroke, and most notes don't have it.
  if (!text.slice(0, bodyStart(text)).includes(spelling)) return true
  return !properties(text).fields.some(({ name, value }) => name === spelling && value === 'false')
}

/** Turns the check of a note on or off. On is how every note starts, so that needs no property. */
export function spellingPatches(text: string, on: boolean) {
  const others = properties(text).fields.filter(({ name }) => name !== spelling)
  return propertyPatches(
    text,
    on ? others : [...others, { name: spelling, type: 'Checkbox', value: 'false' }],
  )
}
