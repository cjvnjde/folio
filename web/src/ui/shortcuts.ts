import { base } from 'w3c-keyname'

export const onMac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '')

/** The parts of keys such as "Mod-Shift-z": what is held, and the key itself. */
export function parts(shortcut: string) {
  const [, held, key] = /^((?:(?:Mod|Ctrl|Alt|Shift)-)*)(.+)$/.exec(shortcut)!
  return { held: held.split('-').filter(Boolean), key }
}

const names: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' }

// Writes keys such as "Mod-Shift-z" the way this computer's own menus do: ⇧⌘Z
// on a Mac and Ctrl+Shift+Z elsewhere.
export function keys(shortcut: string, mac = onMac) {
  const { held, key } = parts(shortcut)
  const name = names[key] ?? (key.length === 1 ? key.toUpperCase() : key)
  if (!mac) return [...held.map((key) => (key === 'Mod' ? 'Ctrl' : key)), name].join('+')
  const symbols = [
    ['Ctrl', '⌃'],
    ['Alt', '⌥'],
    ['Shift', '⇧'],
    ['Mod', '⌘'],
  ].map(([key, symbol]) => (held.includes(key) ? symbol : ''))
  return symbols.join('') + (key === 'click' ? '-' : '') + name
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

export type KeyPress = Pick<
  KeyboardEvent,
  'key' | 'code' | 'keyCode' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'getModifierState'
>

/** Whether the key types a character that needs Alt or AltGr on this keyboard. */
export const typesWithAlt = (event: KeyPress, mac = onMac) =>
  event.key.length === 1 &&
  (event.getModifierState('AltGraph') || (mac && event.altKey && !event.metaKey && !event.ctrlKey))

/** Whether the key types a character, so that a text can begin with it. */
export const typesText = (event: KeyPress, mac = onMac) =>
  event.key.length === 1 && (!(event.metaKey || event.ctrlKey || event.altKey) || typesWithAlt(event, mac))

/**
 * The names of the pressed keys, such as "Mod-Shift-z", the most exact one first. What a key
 * types changes with Shift, Alt and the keyboard, so its place counts as well: Shift with 7
 * types "&" in one country and "/" in another.
 */
export function pressed(event: KeyPress, mac = onMac): string[] {
  const { key, altKey, ctrlKey, metaKey, shiftKey } = event
  const held =
    ((mac ? metaKey : ctrlKey || metaKey) ? 'Mod-' : '') +
    (mac && ctrlKey ? 'Ctrl-' : '') +
    (altKey ? 'Alt-' : '')
  const shift = shiftKey ? 'Shift-' : ''
  if (key.length > 1 && key !== 'Dead') return [held + shift + key]
  const typed = key === ' ' ? 'Space' : key.length === 1 ? shortcutLetter(event) : undefined
  // Browsers give the number of a key by its letter on this keyboard, or by its place if it has none.
  const place = typesWithAlt(event, mac) || typed === 'Space' ? undefined : base[event.keyCode]
  const all = typed ? [held + shift + typed] : []
  if (place && place !== typed) {
    all.push(held + shift + place)
    // The character itself can need Shift, as the dot on a French keyboard.
    if (shiftKey && typed && !/\p{L}/u.test(typed)) all.push(held + typed)
  }
  return all
}
