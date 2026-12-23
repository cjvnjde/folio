import type { Entry } from '../api'
import { saveFile } from '../lib/saveFile'
import { htmlLimit } from '../markdown/htmlLimit'
import type { Vault } from '../sync/types'
import { imagePath, videoPath } from '../vault/fileTypes'
import { action, showError } from './blockTools'
import { htmlPreview } from './htmlPreview'
import { pdf } from './pdf'
import { picture, type ImageOptions } from './picture'
import { PreviewSizes, resizable } from './resize'
import { svgImage } from './svgImage'
import { unload } from './video'
import './render.css'

/** Shows a file of the vault. With options it is part of a note, without them it has the page for itself. */
export async function asset(
  host: HTMLElement,
  entry: Entry,
  assetURL: Vault['assetURL'],
  signal: AbortSignal,
  options?: ImageOptions,
) {
  const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
  const type = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? ''
  const image = imagePath.test(name)
  // A raw <img> in a note or projection never opts an HTML asset into scripts.
  const html = /^(?:html|htm)$/.test(type) && (!options || options.allowHtml)
  const audio = /^(?:mp3|m4a|aac|wav|oga|ogg|flac|opus)$/.test(type)
  const video = videoPath.test(name)
  // A video in a note is a picture. On a page of its own it plays in place.
  const still = image || (video && !!options)
  const content = document.createElement('span')
  content.className = 'fr-media'
  host.replaceChildren(content)
  let actions: HTMLElement | undefined
  if (!still || !options) {
    actions = document.createElement('span')
    actions.className = 'fr-actions'
    const title = document.createElement('span')
    title.className = 'fr-filename'
    const size =
      entry.size < 1024
        ? `${entry.size} B`
        : entry.size < 1024 ** 2
          ? `${(entry.size / 1024).toFixed(1)} KB`
          : `${(entry.size / 1024 ** 2).toFixed(1)} MB`
    title.textContent = `${name} · ${size}`
    actions.append(title)
    if (options?.open) actions.append(action('Open original', options.open))
    host.append(actions)
  }
  if (!image && !html && !audio && !video && type !== 'pdf') content.classList.add('fr-file')
  try {
    const url = await assetURL(entry.id)
    signal.throwIfAborted()
    actions?.append(
      action('Download', () => saveFile(name, url.startsWith('blob:') ? url : `${url}?download=1`)),
    )
    if (still) {
      if (image && entry.size > (type === 'svg' ? 768 * 1024 : 32 * 1024 ** 2))
        throw new Error('Image is too large to preview')
      let src = url
      if (type === 'svg') {
        const response = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        })
        if (!response.ok) throw new Error('SVG unavailable')
        src = svgImage(await response.text(), signal)
      }
      picture(
        content,
        src,
        {
          alt: options?.alt || name,
          width: options?.width || 0,
          video,
          key: entry.hash || entry.id,
          open: options?.open,
          edit: options?.edit,
          comment: options?.comment,
          draw: /^(?:png|jpe?g|webp)$/.test(type) ? options?.draw : undefined,
        },
        signal,
      )
    } else if (html) {
      if (entry.size > htmlLimit) throw new Error('HTML is too large to preview')
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (!response.ok) throw new Error('HTML unavailable')
      const source = await response.text()
      signal.throwIfAborted()
      const frame = htmlPreview(source, options?.connectData)
      frame.title = options?.alt || name
      content.replaceChildren(frame)
    } else if (audio || video) {
      const player = document.createElement(video ? 'video' : 'audio')
      player.controls = true
      player.preload = 'metadata'
      player.setAttribute('aria-label', name)
      player.onerror = () => showError(content, 'Media unavailable or unsupported by this browser')
      signal.addEventListener('abort', () => unload(player), { once: true })
      player.src = url
      content.replaceChildren(player)
    } else if (type === 'pdf') {
      if (entry.size > 64 * 1024 ** 2) throw new Error('PDF is too large to preview')
      await pdf(content, url, name, signal)
    }
  } catch (error) {
    if (!signal.aborted) showError(content, error)
  }
}

export function previewAsset(host: HTMLElement, entry: Entry, assetURL: Vault['assetURL']) {
  const controller = new AbortController()
  host.classList.add('fr-widget', 'fr-asset')
  const frame = document.createElement('span')
  frame.className = 'fr-frame'
  const body = document.createElement('span')
  body.className = 'fr-body'
  frame.append(body)
  host.replaceChildren(frame)
  const sizes = new PreviewSizes(entry.id, 1)
  resizable(frame, sizes.get(0, 'asset'), (size) => sizes.set(0, 1, 'asset', size))
  void asset(body, entry, assetURL, controller.signal)
  return () => {
    controller.abort()
    host.classList.remove('fr-widget', 'fr-asset')
    host.replaceChildren()
  }
}
