import { shortcutLetter } from '../../ui/shortcuts'

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey'>

/**
 * Who a key is for while a drawing is open and nothing is typed. Excalidraw has keys for
 * tools and windows of its own that Folio doesn't show, so those are for nobody.
 */
export function keyTarget(event: Key, tools: string) {
  const { key, altKey, ctrlKey, metaKey } = event
  const mod = ctrlKey || metaKey
  // With a modifier, these clear the whole drawing.
  if (mod && (key === 'Delete' || key === 'Backspace')) return 'nobody'
  if (key.length > 1 || key === ' ') return 'drawing'
  const letter = shortcutLetter(event)
  if (mod) {
    if (!altKey && 'kosj.'.includes(letter)) return 'workspace'
    return "efp/'".includes(letter) ? 'nobody' : 'drawing'
  }
  if (altKey || letter === '?' || letter === '9') return 'nobody'
  return /[a-z]/.test(letter) && !tools.toLowerCase().includes(letter) ? 'nobody' : 'drawing'
}
