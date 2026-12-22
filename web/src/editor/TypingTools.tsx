import { useEffect, useState } from 'react'
import { MessageCircle } from 'lucide-react'
import { textBlocks } from '../assistant/TextMenu'
import type { AssistantProps, Format } from '../types'
import { insertBlocks } from './InsertTools'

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
        {textBlocks.map(([kind, label, Icon]) => (
          <button
            key={kind}
            className="icon"
            aria-label={label}
            title={label}
            aria-pressed={kind === current}
            onClick={() => editor.current?.format(kind)}
          >
            <Icon />
          </button>
        ))}
        <span className="ai-divider" />
        {insertBlocks.map(([kind, label, Icon]) => (
          <button
            key={kind}
            className="icon"
            aria-label={label}
            title={label}
            onClick={() => editor.current?.insertBlock(kind)}
          >
            <Icon />
          </button>
        ))}
      </div>
    </div>
  )
}
