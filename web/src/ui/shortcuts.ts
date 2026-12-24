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
