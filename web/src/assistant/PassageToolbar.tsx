import { MessageCircle, MessageSquarePlus } from 'lucide-react'
import { FormatButtons } from '../editor/typing/FormatButtons'
import { AlignMenu } from '../editor/insert/AlignMenu'
import { ColorMenu } from '../editor/insert/ColorMenu'
import { TextMenu } from '../editor/insert/TextMenu'
import type { ActiveColors, Format } from '../editor/types'
import { useKeys } from '../ui/commands'
import type { AssistantProps } from './state/types'

interface Props {
  editor: AssistantProps['editor']
  /** Where the selected passage and the layer of the assistant are on screen. */
  rect: NonNullable<AssistantProps['rect']>
  bounds: DOMRect
  formats: Format[]
  colors?: ActiveColors
  /** The actions of the assistant. Without it, only the text can be formatted. */
  assist?: { chat: () => void; comment: () => void }
  /** Set while a comment waits for a new passage. */
  reattach?: { attach: () => void; cancel: () => void }
}

/** What to do with the selected passage, floating beside it. */
export function PassageToolbar({ editor, rect, bounds, formats, colors, assist, reattach }: Props) {
  const { titled } = useKeys()
  const y = rect.top - bounds.top
  return (
    <div
      role="group"
      aria-label="Passage actions"
      className="ai-toolbar row"
      style={{
        left: `clamp(min(50%, 276px), ${rect.left + rect.width / 2 - bounds.left}px, max(50%, 100% - 276px))`,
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
              <AlignMenu editor={editor} />
              <span className="ai-divider" />
            </>
          )}
          {rect.table !== 'cells' && (
            <>
              <FormatButtons current={formats} format={(kind) => editor.current?.format(kind)} />
              <ColorMenu editor={editor} colors={colors} />
            </>
          )}
          {rect.table !== 'cells' && assist && <span className="ai-divider" />}
          {assist && (
            <>
              <button title={titled('Add to chat', 'chat')} aria-label="Add to chat" onClick={assist.chat}>
                <MessageCircle size={16} /> <span>Chat</span>
              </button>
              <button title={titled('Comment', 'comment')} aria-label="Comment" onClick={assist.comment}>
                <MessageSquarePlus size={16} /> <span>Comment</span>
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}
