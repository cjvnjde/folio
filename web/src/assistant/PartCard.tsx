import type { Passage } from '../api'
import type { Vault } from '../sync/types'
import { canvasPath } from '../vault/fileTypes'
import { basename } from '../vault/paths'
import { pictured, PartPicture } from './Attached'

/** All of a part, and where it is from. */
export function PartCard({ part, vault }: { part: Passage; vault: Vault }) {
  const { quote, page, place, file } = part
  const { entries } = vault
  const from = entries.find(({ id }) => id === file)
  const picture = quote ? undefined : pictured(part, entries)
  const source = [
    file ? (from ? basename(from.path) : 'A file that is gone') : 'This note',
    page && `page ${page}`,
    // A canvas has only the IDs of its shapes.
    from && !canvasPath.test(from.path) && place,
  ]
  return (
    <>
      {picture ? <PartPicture {...{ part, vault }} file={picture} /> : quote && <p>{quote.slice(0, 500)}</p>}
      <small>{source.filter(Boolean).join(', ')}</small>
    </>
  )
}
