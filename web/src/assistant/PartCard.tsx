import { useMemo } from 'react'
import type { Passage } from '../api'
import type { Vault } from '../sync/types'
import { canvasPath } from '../vault/fileTypes'
import { basename } from '../vault/paths'
import { pictured, PartPicture } from './Attached'
import { partBlocks } from './partWords'

/** All of a part, and where it is from. `note` is the text of the note. */
export function PartCard({ part, vault, note }: { part: Passage; vault: Vault; note: string }) {
  const { quote, page, place, file } = part
  const { entries } = vault
  const from = entries.find(({ id }) => id === file)
  const blocks = useMemo(() => (quote ? partBlocks(part, note) : []), [part, quote, note])
  const picture = quote ? undefined : pictured(part, entries)
  const source = [
    file ? (from ? basename(from.path) : 'A file that is gone') : 'This note',
    page && `page ${page}`,
    // A canvas has only the IDs of its shapes.
    from && !canvasPath.test(from.path) && place,
  ]
  return (
    <>
      {picture && <PartPicture {...{ part, vault }} file={picture} />}
      {blocks.length > 0 && (
        <div className="ai-part-words">
          {blocks.map(({ text, look }, index) => (
            <p key={index} className={look && `is-${look}`}>
              {text}
            </p>
          ))}
        </div>
      )}
      <small>{source.filter(Boolean).join(', ')}</small>
    </>
  )
}
