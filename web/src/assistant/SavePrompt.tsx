import { Popover } from '@base-ui/react/popover'
import { Bookmark } from 'lucide-react'
import { useRef, useState } from 'react'
import type { ChatMessage } from '../api'
import { errorMessage } from '../lib/errors'
import { BackCloses } from '../ui/BackCloses'
import { notify } from '../ui/Toasts'
import { promptName } from '../vault/prompts'
import { label } from '../vault/titles'
import { reusable, savePrompt } from './newPrompt'
import type { AssistantProps } from './types'

/** The button beside a sent message that saves it as a prompt, and asks for its name. */
export function SavePrompt({
  message: { text, passages },
  options: { vault, onError },
  onMenu,
}: {
  message: ChatMessage
  options: AssistantProps
  onMenu: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const prompt = reusable(text, passages)

  function toggle(value: boolean) {
    if (value) setName(promptName(prompt))
    setOpen(value)
    onMenu(value)
  }
  async function save() {
    // A slash would make a folder.
    const chosen = name.replace(/[/\\]/g, ' ').trim()
    if (!chosen) return
    toggle(false)
    try {
      const entry = await savePrompt(vault, chosen, prompt)
      notify(`Saved as “${label(entry)}”. Type / in the chat to use it.`, () => {
        vault.trash(entry.id).catch((error) => onError(errorMessage(error)))
      })
    } catch (error) {
      onError(errorMessage(error))
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={toggle}>
      <Popover.Trigger className="ai-save-prompt" aria-label="Save as prompt" title="Save as prompt">
        <Bookmark size={16} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="ai-menu-anchor" align="start" sideOffset={5} collisionPadding={8}>
          <Popover.Popup className="menu ai-prompt-name" aria-label="Save as prompt" initialFocus={field}>
            <form
              className="row"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <input
                ref={field}
                aria-label="Name of the prompt"
                placeholder="Name"
                value={name}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setName(event.target.value)}
              />
              <button className="primary" disabled={!name.trim()}>
                Save
              </button>
            </form>
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
