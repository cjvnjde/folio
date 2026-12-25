import { memo } from 'react'
import type { Entry } from '../api'
import { pageImage } from '../icons/pageIcons'
import type { Vault } from '../sync/types'
import { Shelf } from './Shelf'
import { presentation, type Tree } from './tree'
import { indent } from './TreeRow'

/** The notes to go back to. */
export const Recent = memo(function Recent({
  notes,
  active,
  tree,
  vault,
  storageKey,
  onOpen,
}: {
  notes: Entry[]
  active: string
  tree: Tree
  vault: Pick<Vault, 'online' | 'assetURL'>
  storageKey: string
  onOpen: (id: string) => void
}) {
  if (!notes.length) return null
  return (
    <Shelf title="Recent" label="Recent notes" items={notes} storageKey={storageKey}>
      {notes.map((entry) => {
        const { title, icon, Glyph } = presentation(entry)
        return (
          <li key={entry.id} data-id={entry.id}>
            <button
              className="fn-item"
              style={indent(1)}
              title={entry.path}
              aria-current={entry.id === active ? 'page' : undefined}
              onClick={() => onOpen(entry.id)}
            >
              <span className="fn-glyph" aria-hidden="true">
                {pageImage(tree.paths, entry, vault) || icon || <Glyph size={16} />}
              </span>
              <span className="fn-label">{title}</span>
            </button>
          </li>
        )
      })}
    </Shelf>
  )
})
