import { useMemo } from 'react'
import type { Document, Passage } from '../../api'
import { noteOfPart } from '../../markdown/passages'
import type { Vault } from '../../sync/types'
import { canvasPath, pageName } from '../../vault/fileTypes'
import { label } from '../../vault/titles'
import { pictured, PartPicture } from './Attached'
import { partBlocks } from './partWords'

/** All of a part, and where it is from. `chat` is where its chat belongs, and `open` the open note. */
export function PartCard({
  part,
  vault,
  chat,
  open,
}: {
  part: Passage
  vault: Vault
  chat: string
  open?: Document
}) {
  const { quote, page, place, file } = part
  const { entries } = vault
  const note = noteOfPart(part, chat)
  const from = entries.find(({ id }) => id === (note ?? file))
  const isHere = !!note && note === open?.id
  const text = isHere ? open.text : ''
  const blocks = useMemo(() => (quote ? partBlocks(part, text) : []), [part, quote, text])
  const picture = quote ? undefined : pictured(part, entries)
  const source = [
    isHere ? 'This note' : from ? label(from) : `A ${file ? 'file' : 'note'} that is gone`,
    // A canvas has only the IDs of its shapes.
    file && from && !canvasPath.test(from.path) && (place ?? pageName(from.path, page)),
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
