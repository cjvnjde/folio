import { useEffect, useState } from 'react'
import { MessageCircle, MessageSquarePlus } from 'lucide-react'
import { FormatButtons } from '../assistant/FormatButtons'
import type { Format } from './types'
import type { AssistantProps } from '../assistant/types'
import { BlockIcon } from './BlockIcon'
import { insertBlocks, textBlocks } from './blocks'

// Stands in for the chat bar on a touch screen. While the keyboard is open it has
// the same text types and blocks as the "/" commands, and for selected text the
// actions that float beside it elsewhere. Menus would take the focus from the text
// and close the keyboard, so every choice is a button of its own.
export function TypingTools({
  editor,
  typing,
  chat,
  working,
  passage,
}: Pick<AssistantProps, 'editor'> & {
  typing: boolean
  // Not there when AI is off.
  chat?: () => void
  working: boolean
  // What to offer for the selected text.
  passage?: {
    formats: Format[]
    table?: 'cell' | 'cells'
    comment?: () => void
    // Set while a comment waits for the text it is moved to.
    reattach?: () => void
    cancel: () => void
  }
}) {
  const shown = typing || !!passage
  const [current, setCurrent] = useState<Format | null>(null)
  useEffect(() => {
    const field = editor.current
    if (!shown || !field) return
    const read = () => setCurrent(field.blockType())
    read()
    return field.watchReading(read)
  }, [shown, editor])
  return (
    <div
      role="toolbar"
      aria-label="Writing tools"
      className="typing-tools row"
      inert={!shown}
      // Keep the caret, and with it the keyboard, in the text.
      onMouseDown={(event) => event.preventDefault()}
    >
      {passage?.reattach ? (
        <>
          <button className="typing-text" onClick={passage.reattach}>
            Reattach here
          </button>
          <button className="typing-text" onClick={passage.cancel}>
            Cancel
          </button>
        </>
      ) : (
        <>
          {chat && (
            <button
              className="icon"
              aria-label="Chat"
              title={passage ? 'Add to chat' : 'Chat about this page'}
              onClick={chat}
            >
              <MessageCircle />
              {working && <span role="status" aria-label="Working" />}
            </button>
          )}
          {passage?.comment && (
            <button className="icon" aria-label="Comment" title="Comment" onClick={passage.comment}>
              <MessageSquarePlus />
            </button>
          )}
          {(chat || passage?.comment) && <span className="ai-divider" />}
          {/* Each list starts from its first tool. */}
          <div className="typing-list row" key={passage ? 'passage' : 'page'}>
            {passage && passage.table !== 'cells' && (
              <FormatButtons current={passage.formats} format={(kind) => editor.current?.format(kind)} />
            )}
            {passage && !passage.table && <span className="ai-divider" />}
            {!passage?.table &&
              textBlocks.map(({ action, label, icon }) => (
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
            {!passage && (
              <>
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
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
