export const onMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')

// Writes keys such as "Mod-Shift-z" the way this computer's own menus do: ⇧⌘Z
// on a Mac and Ctrl+Shift+Z elsewhere.
export function keys(shortcut: string, mac = onMac) {
  const held = shortcut.split('-'),
    last = held.pop()!
  const name = last.length === 1 ? last.toUpperCase() : last
  if (!mac) return [...held.map((key) => (key === 'Mod' ? 'Ctrl' : key)), name].join('+')
  const symbols = [
    ['Alt', '⌥'],
    ['Shift', '⇧'],
    ['Mod', '⌘'],
  ].map(([key, symbol]) => (held.includes(key) ? symbol : ''))
  return symbols.join('') + (last === 'click' ? '-' : '') + name
}

/**
 * The letter that a key with Ctrl or ⌘ stands for, in lower case. A keyboard for Russian or
 * Greek types none of the letters that shortcuts have. There the place of the key counts,
 * as it does for the browser's own shortcuts and for those of the editor.
 */
export function shortcutLetter({
  key,
  code,
  altKey,
}: Pick<KeyboardEvent, 'key' | 'code'> & { altKey?: boolean }) {
  const place = code === 'Period' ? '.' : /^Key([A-Z])$/.exec(code)?.[1]
  // With Alt, a key can type another letter of the same language.
  const foreign = !altKey && /^\p{L}$/u.test(key) && !/\p{Script=Latin}/u.test(key)
  return (foreign && place ? place : key).toLowerCase()
}
