import { useEffect, useEffectEvent } from 'react'
import { onMac, shortcutLetter } from '../ui/shortcuts'

type Shortcut = 'search' | 'create' | 'rename' | 'find' | 'save' | 'source' | 'sidebar' | 'chat' | 'comment'

/** What a key asks for anywhere in the workspace. docs/organize/shortcuts.md lists them. */
function shortcut(event: KeyboardEvent): Shortcut | undefined {
  if (event.key === 'F2') return 'rename'
  if (!event.ctrlKey && !event.metaKey) return
  // Option changes the letter that a Mac reports for M, so its place on the keyboard counts
  // too, as for Alt+M in the file tree. With AltGr, the key types a letter on other keyboards.
  if (event.altKey && event.code === 'KeyM' && !event.getModifierState('AltGraph')) return 'comment'
  switch (shortcutLetter(event)) {
    // Every browser keeps Mod+N for its own windows. This one is free or gives way.
    case 'o':
      return event.shiftKey ? 'create' : 'search'
    case 'k':
      return 'search'
    case 'f':
      return event.shiftKey ? 'search' : 'find'
    case 's':
      return 'save'
    case 'e':
      return 'source'
    case '.':
      return 'sidebar'
    case 'j':
      return 'chat'
    case 'm':
      return event.altKey ? 'comment' : undefined
  }
}

/**
 * Runs the shortcuts of the workspace, also from the title, the chat and other fields.
 * One without a function is left to the browser, and so is every key while a dialog is open.
 */
export function useShortcuts({
  escape,
  covered,
  ...run
}: Record<Shortcut, (() => void) | false | null> & {
  escape: () => void
  // Something lies over the page, so only Escape works.
  covered: () => boolean
}) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    if (document.querySelector('dialog[open]')) return
    const target = event.target as HTMLElement
    if (event.key === 'Escape') {
      if (!target.closest('.ai-menu-anchor, .icon-picker, [role="menu"]')) escape()
      return
    }
    if (covered()) return
    // On a Mac, Ctrl with a letter moves the caret in a field. The note does that itself.
    const field = target.closest('input,textarea,[contenteditable]')
    if (onMac && event.ctrlKey && field && !target.closest('.folio-editor .cm-content')) return
    const name = shortcut(event)
    const action = name && run[name]
    if (!action) return
    action()
    event.preventDefault()
  })
  useEffect(() => {
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])
}
