import { useEffect, useState, type ReactNode } from 'react'
import { MessageCircle, MessageSquarePlus } from 'lucide-react'
import { formats, type Inline } from '../typing/FormatButtons'
import type { ActiveColors, Alignment, Format, EditorRef } from '../types'
import { BlockIcon } from '../parts/BlockIcon'
import { alignBlocks, insertBlocks, textBlocks } from './blocks'
import { ColorGlyph, ColorSwatches } from './ColorMenu'
import { PinnableTools, type Tool } from '../parts/PinnableTools'
import { useKeys } from '../../ui/commands'
import { returnFocus } from '../../ui/takeFocus'

// Stands in for the chat bar on a touch screen. While the keyboard is open it has
// the same text types and blocks as the "/" commands, and for selected text the
// actions that float beside it elsewhere. Menus would take the focus from the text
// and close the keyboard, so every choice is a button of its own.
export function TypingTools({
  editor,
  typing,
  chat,
  work,
  news,
  passage,
}: { editor: EditorRef } & {
  typing: boolean
  // Not there when AI is off.
  chat?: () => void
  // What the assistant is doing, and the way to its chat.
  work?: { line: ReactNode; open: () => void }
  // An answer that nobody has read yet.
  news?: boolean
  // What to offer for the selected text.
  passage?: {
    formats: Format[]
    colors?: ActiveColors
    table?: 'cell' | 'cells'
    comment?: () => void
    // Set while a comment waits for the text it is moved to.
    reattach?: () => void
    cancel: () => void
  }
}) {
  const shown = typing || !!passage
  const { titled } = useKeys()
  const [current, setCurrent] = useState<Format | null>(null)
  const [align, setAlign] = useState<Alignment | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [colorTray, setColorTray] = useState(false)
  const [, refreshColors] = useState(0)
  const showColorTray = colorTray && !!passage && passage.table !== 'cells' && !passage.reattach
  useEffect(() => {
    if (!passage || passage.table === 'cells' || passage.reattach) setColorTray(false)
  }, [passage])
  useEffect(() => {
    const field = editor.current
    if (!shown || !field) return
    const read = () => {
      setCurrent(field.blockType())
      setAlign(field.alignment?.() ?? null)
      setUnavailable(!field.inText())
    }
    read()
    const stop = field.watchReading(read)
    document.addEventListener('focusin', read)
    return () => {
      stop()
      document.removeEventListener('focusin', read)
    }
  }, [shown, editor])
  const row = passage ? 'passage' : 'page'
  const texts = textBlocks.map(({ action, label, icon }): Tool => ({
    id: action,
    label,
    icon: <BlockIcon name={icon} />,
    pressed: action === current,
    unavailable,
    use: () => editor.current?.format(action),
  }))
  const aligns = alignBlocks.map(({ action, label, icon }): Tool => ({
    id: action,
    label,
    icon: <BlockIcon name={icon} />,
    pressed:
      (action === 'alignLeft' && align === 'left') ||
      (action === 'alignCenter' && align === 'center') ||
      (action === 'alignRight' && align === 'right'),
    unavailable,
    use: () => editor.current?.format(action),
  }))
  const inserts = insertBlocks.map(({ action, label, icon }): Tool => ({
    id: action,
    label,
    icon: <BlockIcon name={icon} />,
    unavailable,
    use: () => editor.current?.insertBlock(action),
  }))
  const activeColors = editor.current?.colors?.() ?? passage?.colors ?? { text: '', highlight: '' }
  // Several cells have none.
  const kinds = passage?.table === 'cells' ? [] : (Object.keys(formats) as Inline[])
  const styles: Tool[] = [
    ...kinds.map((kind): Tool => {
      const [label, Icon] = formats[kind]
      return {
        id: kind,
        label,
        title: titled(label, kind),
        icon: <Icon />,
        pressed: passage?.formats.includes(kind),
        use: () => editor.current?.format(kind),
      }
    }),
    ...(passage && passage.table !== 'cells'
      ? [
          {
            id: 'color',
            label: 'Text and highlight color',
            icon: <ColorGlyph colors={activeColors} />,
            pressed: showColorTray,
            use: () => setColorTray((open) => !open),
          },
        ]
      : []),
  ]
  return (
    <>
      {showColorTray && (
        <div
          className="typing-color-tray"
          role="region"
          aria-label="Text and highlight color"
          onMouseDown={(event) => event.preventDefault()}
          onFocus={returnFocus}
        >
          <ColorSwatches
            colors={activeColors}
            onTextColor={(id) => {
              editor.current?.setTextColor?.(id)
              refreshColors((n) => n + 1)
            }}
            onHighlightColor={(id) => {
              editor.current?.setHighlightColor?.(id)
              refreshColors((n) => n + 1)
            }}
          />
        </div>
      )}
      <div
        role="toolbar"
        aria-label="Writing tools"
        className="typing-tools row"
        inert={!shown}
        // Keep the caret, and with it the keyboard, in the text.
        onMouseDown={(event) => event.preventDefault()}
        onFocus={returnFocus}
      >
        {work && (
          <button className="typing-work" title="Open chat" onClick={work.open}>
            {work.line}
          </button>
        )}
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
                title={passage ? 'Add to chat' : 'Chat about this note'}
                onClick={chat}
              >
                <MessageCircle />
                {news && <span role="status" aria-label="New answer" />}
              </button>
            )}
            {passage?.comment && (
              <button className="icon" aria-label="Comment" title="Comment" onClick={passage.comment}>
                <MessageSquarePlus />
              </button>
            )}
            {(chat || passage?.comment) && <span className="ai-divider" />}
            {/* Each list starts from its first tool, and has its own pins. */}
            <PinnableTools
              key={row}
              row={row}
              groups={
                passage
                  ? [styles, passage.table ? [] : texts, passage.table ? [] : aligns]
                  : [texts, aligns, inserts]
              }
            />
          </>
        )}
      </div>
    </>
  )
}
