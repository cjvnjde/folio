import { useEffect, useState } from 'react'
import { ImageOff } from 'lucide-react'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { availableName, iconFolder, iconPath, ownIconFolder } from '../vault/paths'
import { label, splitTitle } from '../vault/titles'
import { whole, type Box } from '../ui/crop'
import { iconName, keptElsewhere } from './ownIcons'

const iconSize = 192

// Let the browser decode its supported image formats, including SVG in image
// mode. Store only a small raster so icons never run code or load resources.
export async function openPicture(file: File, uploadLimit: number) {
  if (file.size > uploadLimit) throw new Error('File exceeds the upload limit.')
  const image = new Image()
  const source = !file.type && /\.svg$/i.test(file.name) ? file.slice(0, file.size, 'image/svg+xml') : file
  image.src = URL.createObjectURL(source)
  try {
    await image.decode()
    return image
  } catch {
    throw new Error('Choose an image this browser can display.')
  } finally {
    URL.revokeObjectURL(image.src)
  }
}

/** A picture, or a part of it, as a small PNG. */
export async function iconFile(picture: HTMLImageElement | HTMLCanvasElement, name: string, part?: Box) {
  const { x, y, width, height } =
    part ??
    whole(
      picture instanceof HTMLImageElement
        ? { width: picture.naturalWidth, height: picture.naturalHeight }
        : picture,
    )
  const scale = Math.min(1, iconSize / Math.max(width, height))
  const canvas = new OffscreenCanvas(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  )
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare the icon.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(picture, x, y, width, height, 0, 0, canvas.width, canvas.height)
  return new File([await canvas.convertToBlob({ type: 'image/png' })], `${name}.png`, { type: 'image/png' })
}

/**
 * Gives a note a picture that was uploaded to the folder of icons, in place of the one that
 * it has. Without a picture, the note only loses that one, which the owner can still choose.
 */
export async function placeIcon(
  { at, trash, move, entries }: Pick<Vault, 'at' | 'trash' | 'move' | 'entries'>,
  note: string,
  picture?: Entry,
) {
  const path = iconPath(note)
  const before = at(path)
  // The same picture again is the same file.
  if (before && before.id !== picture?.id) {
    const page = entries.find((entry) => entry.id === note)
    if (!page || keptElsewhere(entries, before)) await trash(before.id)
    else {
      const name = iconName(splitTitle(label(page)).title)
      await move(before.id, availableName(entries, ownIconFolder, `${name}.png`))
    }
  }
  if (picture && picture.path !== path) await move(picture.id, path)
}

/** Does it with the picture that the assistant chose, a PNG in Base64. */
export async function changeIcon(
  vault: Pick<Vault, 'at' | 'trash' | 'move' | 'upload' | 'entries'>,
  note: string,
  png?: string,
) {
  if (!png) return placeIcon(vault, note)
  const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0))
  const file = new File([bytes], `${note}.png`, { type: 'image/png' })
  await placeIcon(vault, note, await vault.upload(file, iconFolder))
}

// Image models paint on an opaque background. Ask for a plain one.
export const iconPrompt = (description: string) =>
  `A single emoji-style icon of ${description.trim()}. One centered subject with bold, simple shapes, ` +
  'smooth shading and a clear silhouette, like a modern emoji. Plain pure white background, generous margin. ' +
  'No text, no letters, no border, no frame.'

// Make a plain background transparent: flood from the edges through pixels
// close to the border color, feathering the outline, then crop to the
// subject on a square canvas. A busy background is kept as it is.
export async function cutOut(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  const scale = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height))
  const width = Math.max(1, Math.round(bitmap.width * scale)),
    height = Math.max(1, Math.round(bitmap.height * scale))
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) return blob
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  const image = context.getImageData(0, 0, width, height)
  const px = image.data
  const border: number[] = []
  for (let x = 0; x < width; x++) border.push(x, x + (height - 1) * width)
  for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1)
  const median = (channel: number) => {
    const values = border.map((i) => px[i * 4 + channel]).sort((a, b) => a - b)
    return values[values.length >> 1]
  }
  const background = [median(0), median(1), median(2)]
  const away = (i: number) =>
    Math.hypot(px[i * 4] - background[0], px[i * 4 + 1] - background[1], px[i * 4 + 2] - background[2])
  const limit = 54
  if (border.filter((i) => away(i) < limit / 2).length < border.length * 0.7) return blob
  const seen = new Uint8Array(width * height)
  const queue = border.filter((i) => away(i) < limit)
  for (const i of queue) seen[i] = 1
  while (queue.length) {
    const i = queue.pop()!
    const distance = away(i)
    px[i * 4 + 3] = Math.round(px[i * 4 + 3] * Math.min(1, Math.max(0, (distance - limit / 2) / (limit / 2))))
    const x = i % width
    for (const next of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width])
      if (next >= 0 && next < seen.length && !seen[next] && away(next) < limit) {
        seen[next] = 1
        queue.push(next)
      }
  }
  let left = width,
    top = height,
    right = -1,
    bottom = -1
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (px[(y * width + x) * 4 + 3] > 24) {
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
  if (right < 0) return blob
  context.putImageData(image, 0, 0)
  const side = Math.ceil(Math.max(right - left + 1, bottom - top + 1) * 1.08)
  const square = new OffscreenCanvas(side, side)
  square
    .getContext('2d')
    ?.drawImage(
      canvas,
      left,
      top,
      right - left + 1,
      bottom - top + 1,
      Math.round((side - (right - left + 1)) / 2),
      Math.round((side - (bottom - top + 1)) / 2),
      right - left + 1,
      bottom - top + 1,
    )
  return square.convertToBlob({ type: 'image/png' })
}

// What it takes to show a picture of the vault.
export type PictureSource = Pick<Vault, 'assetURL' | 'online'>

export function IconImage({ asset, vault }: { asset: Entry; vault: PictureSource }) {
  const { assetURL, online } = vault
  const [url, setURL] = useState<string | null>()
  useEffect(() => {
    let current = true
    assetURL(asset.id).then(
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
  }, [asset.id, asset.hash, assetURL, online])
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

/** The picture that a note has as its icon. */
export const iconPicture = (entries: Entry[], entry: Entry) =>
  entry.kind === 'note'
    ? entries.find((e) => !e.deleted && e.kind === 'asset' && e.path === iconPath(entry.id))
    : undefined

/** The same, with the files by their paths. */
export function pageIcon(paths: Map<string, Entry>, entry: Entry) {
  const asset = entry.kind === 'note' ? paths.get(iconPath(entry.id)) : undefined
  return asset?.kind === 'asset' ? asset : undefined
}

export function pageImage(paths: Map<string, Entry>, entry: Entry, vault: PictureSource) {
  const asset = pageIcon(paths, entry)
  return asset && <IconImage key={asset.id} asset={asset} vault={vault} />
}
