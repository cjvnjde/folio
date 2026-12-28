// What a conversation shows outside of itself, and what only gives it more or less room.
const parts = [
  '.ai-reference-preview',
  '.source-card',
  '.ai-menu-anchor',
  // The languages of code in a message.
  '.folio-language-layer',
  // It is above the whole page, and what was open is there again after it.
  'dialog',
  '.resize',
].join()

/** Whether an open chat or comment stays open when this is pressed, although it is not in it. */
export const staysOpen = (target: Element) => !!target.closest(parts)
