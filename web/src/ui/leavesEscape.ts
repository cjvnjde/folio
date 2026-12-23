import type { Drawer } from '@base-ui/react/drawer'

/**
 * Whether Escape asked to close a drawer. The drawer then stays as it is and
 * the key goes on to the app, which has more to close (see useShortcuts).
 */
export function leavesEscape(details: Drawer.Root.ChangeEventDetails) {
  if (details.reason !== 'escape-key') return false
  details.cancel()
  details.allowPropagation()
  return true
}
