import { useEffect, useEffectEvent, useState, type RefObject } from 'react'
import { Tooltip } from '@base-ui/react/tooltip'
import type { Vault } from '../sync/types'
import { hideTitle, whileResting } from '../ui/rest'
import { purposeOf } from '../vault/descriptions'
import type { Tree } from './tree'

/**
 * What the note or folder with this ID says that it is for. A folder has the words of its project
 * note. Without them, or when this device can't read the note now, there is nothing to show.
 */
export async function readPurpose(tree: Tree, read: Vault['read'], id: string) {
  const entry = tree.byId.get(id)
  const note = entry?.kind === 'folder' ? tree.projects.get(entry.path) : entry
  if (note?.kind !== 'note') return ''
  try {
    return purposeOf(await read(note.id))
  } catch {
    return ''
  }
}

/** Says beside the sidebar what a note or folder is for, while the mouse rests on its row. */
export function PurposeCard({
  rows,
  tree,
  read,
}: {
  /** What the rows are in. */
  rows: RefObject<HTMLElement | null>
  tree: Tree
  read: Vault['read']
}) {
  // It keeps its text while it fades out.
  const [card, setCard] = useState<{ row: Element; text: string }>()
  const [open, setOpen] = useState(false)
  const rest = useEffectEvent(async (target: Element, shown: AbortSignal) => {
    const row = target.closest<HTMLElement>('.fn-item')
    const id = row?.closest<HTMLElement>('[data-entry], [data-id]')?.dataset
    // The buttons in a row say what they do themselves, and a new name is written in it.
    if (!row || !id || target.closest('.fn-add, .fn-rename')) return
    const text = await readPurpose(tree, read, id.entry ?? id.id!)
    if (!text || shown.aborted) return
    hideTitle(row, shown)
    setCard({ row, text })
    setOpen(true)
    shown.addEventListener('abort', () => setOpen(false), { once: true })
  })
  useEffect(() => {
    const ends = new AbortController()
    whileResting(rows.current!, ({ target }, shown) => void rest(target, shown), ends.signal)
    return () => ends.abort()
  }, [rows])
  return (
    <Tooltip.Root open={open} disableHoverablePopup>
      <Tooltip.Portal>
        <Tooltip.Positioner
          className="fn-purpose-place"
          anchor={card?.row}
          // Beside the sidebar, which is a little wider than its rows. In a narrow window, below the row.
          side="right"
          align="start"
          sideOffset={({ side }) => (side === 'right' ? 17 : 4)}
          collisionPadding={8}
        >
          <Tooltip.Popup className="fn-purpose" role="tooltip" dir="auto">
            <span>{card?.text}</span>
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  )
}
