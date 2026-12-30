import { Suspense, useMemo, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import type { Entry } from '../../api'
import { rememberEmoji, useRecentEmoji, type SkinTone } from '../../icons/emojiState'
import { LazyEmojiPicker as EmojiPicker, LoadingEmoji } from '../../icons/lazyEmojiPicker'
import '../../icons/pageIcons.css'
import { BackCloses } from '../../ui/BackCloses'
import { ErrorBoundary } from '../../ui/ErrorBoundary'

/** Picks an emoji right at the caret, showing recent choices first. */
export function EmojiPopover({
  view,
  pos,
  initialQuery,
  skinTone,
  suggest,
  close,
}: {
  view: EditorView
  pos: number
  initialQuery?: string
  skinTone?: SkinTone
  suggest?: boolean
  close: () => void
}) {
  const [open, setOpen] = useState(true)
  const recent = useRecentEmoji()
  const anchor = useMemo(
    () => ({
      getBoundingClientRect() {
        const coords = view.coordsAtPos(Math.min(pos, view.state.doc.length))
        if (coords) return new DOMRect(coords.left, coords.top, 0, coords.bottom - coords.top)
        const box = view.contentDOM.getBoundingClientRect()
        return new DOMRect(box.left, box.top, 0, 20)
      },
    }),
    [view, pos],
  )

  function pick(value: string | Entry) {
    if (typeof value !== 'string' || !value) return
    rememberEmoji(value)
    const { from, to } = view.state.selection.main
    view.dispatch({
      changes: { from, to, insert: value },
      selection: { anchor: from + value.length },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.complete',
      scrollIntoView: true,
    })
    setOpen(false)
    view.focus()
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, details) => {
        setOpen(next)
        if (!next && details.reason === 'escape-key') view.focus()
      }}
      onOpenChangeComplete={(next) => {
        if (!next) close()
      }}
    >
      <Popover.Portal>
        <Popover.Positioner
          className="z-50"
          anchor={anchor}
          align="start"
          sideOffset={5}
          collisionPadding={8}
        >
          <Popover.Popup
            className="icon-picker"
            aria-label="Insert emoji"
            initialFocus={false}
            finalFocus={false}
          >
            <div className="icon-list">
              <ErrorBoundary>
                <Suspense fallback={<LoadingEmoji placeholder="Search emoji…" />}>
                  <EmojiPicker
                    select={pick}
                    suggest={suggest}
                    skinTone={skinTone}
                    recent={recent}
                    initialQuery={initialQuery}
                    placeholder="Search emoji…"
                  />
                </Suspense>
              </ErrorBoundary>
            </div>
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
