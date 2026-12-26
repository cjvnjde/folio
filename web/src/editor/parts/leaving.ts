// What is typed in a field of its own, such as a cell of a table, a property or a footnote,
// reaches the note when that field closes. A page that goes away closes nothing.

/**
 * Saves such a text while the page or the note can still be left. `hidden` also counts a page
 * that is out of sight, because a phone can end it there without another event.
 */
export function onLeave(save: () => void, signal: AbortSignal, hidden = true) {
  // The app saves the note or opens another one in the same events.
  const first = { capture: true, signal }
  for (const type of ['beforeunload', 'pagehide', 'popstate']) window.addEventListener(type, save, first)
  if (hidden) document.addEventListener('visibilitychange', () => document.hidden && save(), first)
}
