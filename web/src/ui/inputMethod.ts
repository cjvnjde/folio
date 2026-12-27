interface Typed {
  type: string
  isComposing: boolean
  keyCode?: number
}

/**
 * Whether an event belongs to an input method, such as one for Japanese. Enter only takes the word
 * that it suggests then, and Escape drops it. Safari has ended the composition before it sends that
 * key, and only the code 229 tells it from others. In a `keypress`, 229 is the letter "å".
 */
export function forInputMethod(event: Typed | { nativeEvent: Typed }) {
  // oxlint-disable-next-line eslint/no-restricted-properties
  const { type, isComposing, keyCode } = 'nativeEvent' in event ? event.nativeEvent : event
  return isComposing || (type === 'keydown' && keyCode === 229)
}
