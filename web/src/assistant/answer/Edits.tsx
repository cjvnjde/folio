import { Popover } from '@base-ui/react/popover'
import { FileDiff } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { TextChange } from '../../api'
import { BackCloses } from '../../ui/BackCloses'
import { whileResting } from '../../ui/rest'
import { passagesOf } from './compare'

/** What an answer took out of a note, and what came in its place. */
function Changes({ changes }: { changes: TextChange[] }) {
  const passages = useMemo(() => changes.flatMap(passagesOf), [changes])
  if (!passages.length) return <p>Only the spacing changed.</p>
  return passages.map((parts, i) => (
    <p key={i} dir="auto" data-whole={parts.every(({ kind }) => kind) || undefined}>
      {parts.map(({ text, kind }, i) =>
        kind === 'removed' ? <del key={i}>{text}</del> : kind === 'added' ? <ins key={i}>{text}</ins> : text,
      )}
    </p>
  ))
}

/**
 * The icon that shows what an answer changed in a note: while the mouse rests on it, or
 * until the owner closes it after a click.
 */
export function ShowEdits({ changes }: { changes: TextChange[] }) {
  const [shown, show] = useState<'resting' | 'clicked'>()
  const button = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const leave = () => show((shown) => (shown === 'resting' ? undefined : shown))
  useEffect(() => {
    const ends = new AbortController()
    const host = button.current!
    whileResting(
      host,
      (_, over) => {
        show((shown) => shown ?? 'resting')
        over.addEventListener(
          'abort',
          () => {
            // The click that follows keeps it open.
            const { reason } = over
            const pressed = reason instanceof Event && reason.type === 'pointerdown'
            if (!pressed || !host.contains(reason.target as Node)) leave()
          },
          { once: true },
        )
      },
      ends.signal,
    )
    return () => ends.abort()
  }, [])
  return (
    <Popover.Root
      open={!!shown}
      onOpenChange={(open, { reason }) =>
        show((shown) => (open || (shown === 'resting' && reason === 'trigger-press') ? 'clicked' : undefined))
      }
    >
      <Popover.Trigger
        ref={button}
        className="ai-show-edits"
        aria-label="Show changes"
        onPointerLeave={leave}
      >
        <FileDiff size={15} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          className="ai-menu-anchor"
          data-resting={shown === 'resting' || undefined}
          sideOffset={5}
          collisionPadding={8}
          // In the right panel, the other side of the button is the note.
          collisionAvoidance={{ align: 'shift' }}
        >
          <Popover.Popup
            ref={popup}
            className="menu ai-edits"
            aria-label="Changes"
            // Someone who only looks may be writing.
            initialFocus={shown !== 'resting'}
            finalFocus={() => !!popup.current?.contains(document.activeElement)}
          >
            <Changes changes={changes} />
            {shown === 'clicked' && <BackCloses />}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Below the last answer, when the note had changed and nothing in it could be edited. */
export function NotEdited({ reuse }: { reuse: () => void }) {
  return (
    <section className="ai-changes row" aria-label="Assistant changes">
      <span role="status">The text changed. No edits applied.</span>
      <button onClick={reuse}>Reuse request</button>
    </section>
  )
}
