import { useEffect, useState } from 'react'
import { ImageOff } from 'lucide-react'
import type { Entry, Vault } from './types'

// Page IDs survive renames and moves. Keep one stable path, independent of
// the folder used for ordinary attachments beside each note.
export const iconFolder = 'assets/page-icons'
export const iconPath = (id: string) => `${iconFolder}/${id}.png`

// Let the browser decode its supported image formats, including SVG in image
// mode. Store only a small raster so icons never run code or load resources.
export async function iconFile(file: File, id: string, uploadLimit: number) {
  if (file.size > uploadLimit) throw new Error('File exceeds the upload limit.')
  const image = new Image()
  const source = !file.type && /\.svg$/i.test(file.name) ? file.slice(0, file.size, 'image/svg+xml') : file
  image.src = URL.createObjectURL(source)
  try {
    try {
      await image.decode()
    } catch {
      throw new Error('Choose an image this browser can display.')
    }
    const scale = Math.min(1, 192 / Math.max(image.naturalWidth, image.naturalHeight))
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(image.naturalWidth * scale)),
      Math.max(1, Math.round(image.naturalHeight * scale)),
    )
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not prepare the page icon.')
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const png = await canvas.convertToBlob({ type: 'image/png' })
    return new File([png], `${id}.png`, { type: 'image/png' })
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

export function IconImage({ asset, vault }: { asset: Entry; vault: Vault }) {
  const [url, setURL] = useState<string | null>()
  useEffect(() => {
    let current = true
    vault.assetURL(asset.id).then(
      (src) => {
        if (current) setURL(src)
      },
      () => {
        if (current) setURL(null)
      },
    )
    return () => {
      current = false
    }
  }, [asset.id, asset.hash, vault.assetURL, vault.online])
  if (url === null) return <ImageOff size="1em" aria-hidden="true" />
  return (
    <img
      className="page-icon-image"
      alt=""
      src={url}
      loading="lazy"
      draggable={false}
      onError={() => setURL(null)}
    />
  )
}

export function pageImage(paths: Map<string, Entry>, entry: Entry, vault: Vault) {
  if (entry.kind !== 'note') return null
  const asset = paths.get(iconPath(entry.id))
  return asset?.kind === 'asset' && <IconImage key={asset.id} asset={asset} vault={vault} />
}
