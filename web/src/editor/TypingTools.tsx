import { useEffect, useState } from 'react'
import { MessageCircle } from 'lucide-react'
import type { AssistantProps, Format } from '../types'
import { BlockIcon } from './BlockIcon'
import { insertBlocks, textBlocks } from './blocks'

// Stands in for the chat bar while a touch keyboard is open: the same text types
// and blocks as the "/" commands, one tap away. Menus would take the focus from
// the text and close the keyboard, so every choice is a button of its own.
export function TypingTools({
  editor,
  typing,
  chat,
  working,
}: Pick<AssistantProps, 'editor'> & {
  typing: boolean
  // Not there when AI is off.
  chat?: () => void
  working: boolean
}) {
  const [current, setCurrent] = useState<Format | null>(null)
  useEffect(() => {
    const field = editor.current
    if (!typing || !field) return
    const read = () => setCurrent(field.blockType())
    read()
    return field.watchReading(read)
  }, [typing, editor])
  return (
    <div
      role="toolbar"
      aria-label="Writing tools"
      className="typing-tools row"
      inert={!typing}
      // Keep the caret, and with it the keyboard, in the text.
      onMouseDown={(event) => event.preventDefault()}
    >
      {chat && (
        <>
          <button className="icon" aria-label="Chat" title="Chat about this page" onClick={chat}>
            <MessageCircle />
            {working && <span role="status" aria-label="Working" />}
          </button>
          <span className="ai-divider" />
        </>
      )}
      <div className="typing-list row">
        {textBlocks.map(({ action, label, icon }) => (
          <button
            key={action}
            className="icon"
            aria-label={label}
            title={label}
            aria-pressed={action === current}
            onClick={() => editor.current?.format(action)}
          >
            <BlockIcon name={icon} />
          </button>
        ))}
        <span className="ai-divider" />
        {insertBlocks.map(({ action, label, icon }) => (
          <button
            key={action}
            className="icon"
            aria-label={label}
            title={label}
            onClick={() => editor.current?.insertBlock(action)}
          >
            <BlockIcon name={icon} />
          </button>
        ))}
      </div>
    </div>
  )
}
