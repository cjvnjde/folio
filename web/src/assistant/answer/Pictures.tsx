import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Check, Download, SquarePen } from 'lucide-react'
import type { Activity, Picture } from '../../api'
import { saveAsset } from '../../editor/media/asset'
import { zoom } from '../../editor/media/lightbox'
import { errorMessage } from '../../lib/errors'
import { attachmentLinks } from '../../vault/attachments'
import { useDone } from '../../ui/useDone'
import { basename } from '../../vault/paths'
import { openNote } from '../state/ownChat'
import type { AssistantProps } from '../state/types'
import '../../editor/parts/blockTools.css'

interface Props {
  options: AssistantProps
  /** The answer is on its way, and the file can come a moment after the news of it. */
  arriving?: boolean
}

function PictureOf({ picture, options, arriving }: Props & { picture: Picture }) {
  const { vault, editor, onError } = options
  const { assetURL, online } = vault
  const image = useRef<HTMLImageElement>(null)
  const [url, setURL] = useState<string>()
  const [error, setError] = useState('')
  const [added, showAdded] = useDone()
  const entry = vault.entries.find(({ id }) => id === picture.id)
  const { id, hash, deleted } = entry ?? {}
  useEffect(() => {
    if (!id || deleted) return
    let active = true
    void assetURL(id).then(
      (url) => active && setURL(url),
      (reason) => {
        if (!active) return
        setURL(undefined)
        setError(errorMessage(reason))
      },
    )
    return () => {
      active = false
    }
    // One that is not on this device comes with the connection.
  }, [id, hash, deleted, assetURL, online])

  // The chat can be here before the list of files.
  if (deleted || (!entry && !arriving && vault.checked))
    return <p className="ai-picture-gone">This picture was deleted.</p>
  const name = entry ? basename(entry.path) : ''
  // A chat on a page of its own has no note beside it.
  const note = openNote(options)
  function add() {
    const link = attachmentLinks(note!.path, [{ file: { name, type: '' }, path: entry!.path }])
    if (!editor.current?.addEmbed(link)) return onError('The picture could not be added to this note.')
    showAdded()
  }
  async function download() {
    try {
      saveAsset(name, await assetURL(entry!.id))
    } catch (reason) {
      onError(errorMessage(reason))
    }
  }
  const label = added ? 'Added to the note' : 'Add to the note'
  return (
    <div
      className="ai-picture"
      style={{ '--ratio': picture.width / picture.height || 1 } as CSSProperties}
      role="group"
      aria-label={name || 'Picture'}
    >
      {!url && error ? (
        <p>{error}</p>
      ) : (
        <button aria-label="Show large" disabled={!url} onClick={() => zoom(image.current!)}>
          {url && <img ref={image} src={url} alt={name.replace(/\.[^.]+$/, '')} />}
        </button>
      )}
      {url && (
        <div className="fr-block-tools">
          {note && (
            <button className="icon" aria-label={label} title={label} onClick={add}>
              {added ? <Check size={16} /> : <SquarePen size={16} />}
            </button>
          )}
          <button className="icon" aria-label="Download" title="Download" onClick={() => void download()}>
            <Download size={16} />
          </button>
        </div>
      )}
    </div>
  )
}

/** The pictures that the assistant made for an answer. */
export function Pictures({ activity, ...props }: Props & { activity?: Activity[] }) {
  return activity?.map(
    ({ picture }) => picture && <PictureOf key={picture.id} picture={picture} {...props} />,
  )
}
