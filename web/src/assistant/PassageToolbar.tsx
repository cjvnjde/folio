import { MessageCircle, MessageSquarePlus } from 'lucide-react'
import { FormatButtons } from '../editor/FormatButtons'
import { TextMenu } from '../editor/TextMenu'
import type { Format } from '../editor/types'
import { keys } from '../ui/shortcuts'
import type { AssistantProps } from './types'

interface Props {
  editor: AssistantProps['editor']
  /** Where the selected passage and the layer of the assistant are on screen. */
  rect: NonNullable<AssistantProps['rect']>
  bounds: DOMRect
  formats: Format[]
  /** The actions of the assistant. Without it, only the text can be formatted. */
  assist?: { busy: boolean; chat: () => void; comment: () => void }
  /** Set while a comment waits for a new passage. */
  reattach?: { attach: () => void; cancel: () => void }
}

/** What to do with the selected passage, floating beside it. */
export function PassageToolbar({ editor, rect, bounds, formats, assist, reattach }: Props) {
  const y = rect.top - bounds.top
  return (
    <div
      role="group"
      aria-label="Passage actions"
      className="ai-toolbar row"
      style={{
        left: `clamp(min(50%, 232px), ${rect.left + rect.width / 2 - bounds.left}px, max(50%, 100% - 232px))`,
        top: `clamp(4px, ${y >= 48 ? y - 46 : rect.bottom - bounds.top + 8}px, 100% - var(--bottom-space) - 14px)`,
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {reattach ? (
        <>
          <button onClick={reattach.attach}>Reattach here</button>
          <button onClick={reattach.cancel}>Cancel</button>
        </>
      ) : (
        <>
          {!rect.table && (
            <>
              <TextMenu editor={editor} />
              <span className="ai-divider" />
            </>
          )}
          {rect.table !== 'cells' && (
            <FormatButtons current={formats} format={(kind) => editor.current?.format(kind)} />
          )}
          {rect.table !== 'cells' && assist && <span className="ai-divider" />}
          {assist && (
            <>
              <button
                title={`Add to chat (${keys('Mod-j')})`}
                aria-label="Add to chat"
                disabled={assist.busy}
                onClick={assist.chat}
              >
                <MessageCircle size={16} /> <span>Chat</span>
              </button>
              <button title={`Comment (${keys('Mod-Alt-m')})`} aria-label="Comment" onClick={assist.comment}>
                <MessageSquarePlus size={16} /> <span>Comment</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}
