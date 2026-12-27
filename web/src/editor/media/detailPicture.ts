import type { Entry, Frame } from '../../api'
import type { Vault } from '../../sync/types'
import { drawArea } from './pdf'

// The detail of a page or a picture that the owner framed, as a small picture of its own.

const widest = 640
const most = 60
const made = new Map<string, Promise<string>>()

async function cut(url: string, { x, y, width, height }: Frame) {
  const image = new Image()
  image.src = url
  await image.decode()
  const { naturalWidth, naturalHeight } = image
  const area = [
    (x / 100) * naturalWidth,
    (y / 100) * naturalHeight,
    (width / 100) * naturalWidth,
    (height / 100) * naturalHeight,
  ] as const
  const scale = Math.min(1, widest / area[2])
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(area[2] * scale))
  canvas.height = Math.max(1, Math.round(area[3] * scale))
  canvas.getContext('2d')!.drawImage(image, ...area, 0, 0, canvas.width, canvas.height)
  return canvas
}

/** Gives the address of a picture of a detail, for an image on the page. */
export function detailPicture(
  { id, hash }: Entry,
  { page, frame }: { page?: number; frame: Frame },
  assetURL: Vault['assetURL'],
) {
  const key = JSON.stringify([id, hash, page, frame])
  const known = made.get(key)
  if (known) return known
  const picture = assetURL(id)
    .then((url) => (page ? drawArea(url, page, frame, widest) : cut(url, frame)))
    .then((canvas) => canvas.toDataURL('image/webp', 0.86))
  made.set(key, picture)
  if (made.size > most) made.delete(made.keys().next().value!)
  // It can work later, such as with a connection.
  picture.catch(() => made.delete(key))
  return picture
}
