import { useEffect, useEffectEvent } from 'react'
import { commandsFor, type CommandId } from '../ui/commands'
import { forInputMethod } from '../ui/inputMethod'
import { onMac } from '../ui/shortcuts'

type Shortcut = 'search' | 'create' | 'rename' | 'find' | 'save' | 'source' | 'sidebar' | 'chat' | 'comment'

// These work whatever the page shows.
const around = new Set<CommandId>(['search', 'create', 'sidebar'])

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
  // Something lies over the page. Only Escape and what has nothing to do with the page work.
  covered: () => boolean
}) {
  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || forInputMethod(event)) return
    if (document.querySelector('dialog[open]')) return
    const target = event.target as HTMLElement
    if (event.key === 'Escape') {
      if (!target.closest('.ai-menu-anchor, .icon-picker, [role="menu"]')) escape()
      return
    }
    const asked = commandsFor(event, onMac)
    // On a Mac, Ctrl works like ⌘, except where it moves the caret. The note does that itself.
    const field = target.closest('input,textarea,[contenteditable]')
    if (onMac && event.ctrlKey && (!field || target.closest('.folio-editor .cm-content')))
      asked.push(...commandsFor(event, false))
    const actions: Partial<Record<CommandId, (() => void) | false | null>> = run
    const action = asked.map((id) => (!covered() || around.has(id)) && actions[id]).find(Boolean)
    if (!action) return
    action()
    event.preventDefault()
  })
  useEffect(() => {
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [])
}
