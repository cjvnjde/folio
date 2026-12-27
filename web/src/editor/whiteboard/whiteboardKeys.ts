import { commandsFor, type CommandId } from '../../ui/commands'
import { shortcutLetter, type KeyPress } from '../../ui/shortcuts'

// What the workspace does while a drawing is over it.
const workspace: CommandId[] = ['search', 'create', 'save', 'chat', 'sidebar']

/**
 * Who a key is for while a drawing is open and nothing is typed. Excalidraw has keys for
 * tools and windows of its own that Folio doesn't show, so those are for nobody.
 */
export function keyTarget(event: KeyPress, tools: string) {
  const { key, altKey, ctrlKey, metaKey } = event
  const mod = ctrlKey || metaKey
  if (commandsFor(event).some((id) => workspace.includes(id))) return 'workspace'
  // With a modifier, these clear the whole drawing.
  if (mod && (key === 'Delete' || key === 'Backspace')) return 'nobody'
  if (key.length > 1 || key === ' ') return 'drawing'
  const letter = shortcutLetter(event)
  if (mod) return "kosj.efp/'".includes(letter) ? 'nobody' : 'drawing'
  if (altKey || letter === '?' || letter === '9') return 'nobody'
  return /[a-z]/.test(letter) && !tools.toLowerCase().includes(letter) ? 'nobody' : 'drawing'
}
