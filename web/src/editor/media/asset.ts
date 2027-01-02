import { createElement } from 'react'
import type { Entry } from '../../api'
import { saveFile } from '../../lib/saveFile'
import { fileSize } from '../../lib/text'
import { htmlLimit } from '../../markdown/htmlLimit'
import type { Vault } from '../../sync/types'
import {
  audioPath,
  htmlPath,
  imagePath,
  largestPdf,
  largestPicture,
  pdfPath,
  picturePath,
  videoPath,
} from '../../vault/fileTypes'
import { basename } from '../../vault/paths'
import { unplayable } from '../../voice/AudioPlayer'
import type { VoiceNotes } from '../../voice/voiceNotes'
import { AudioRow } from './AudioRow'
import type { Quoted } from '../../markdown/passages'
import { action, fileButtons, showError, tooLarge, unavailable, type ShowTools } from '../parts/blockTools'
import { htmlPreview } from './htmlPreview'
import { editablePicture } from './imageReference'
import { pdf } from './pdf'
import { picture, type ImageOptions } from './picture'
import { render, unmount } from '../parts/reactWidget'
import { resizable } from '../render/resizable'
import { PreviewSizes } from '../parts/resize'
import { largestSvg, svgImage } from '../parts/svgImage'
import { arriveSoftly } from '../render/waiting'
import { transcription } from './transcription'
import { unload } from './video'
import '../render/render.css'

/** Downloads a file from the address that the vault gives for it. */
export const saveAsset = (name: string, url: string) =>
  saveFile(
    name,
    url.startsWith('blob:') || /^https?:\/\//i.test(url)
      ? url
      : `${url}${url.includes('?') ? '&' : '?'}download=1`,
  )

/** Renders an audio row or compact inline audio pill inside a host element. */
export function audioEmbed(
  host: HTMLElement,
  props: {
    name: string
    label?: string
    url: string
    inline?: boolean
    actions: {
      download?: () => void
      open?: () => void
      comment?: () => void
      asLink?: () => void
      remove?: () => void
      voice?: { notes: VoiceNotes; note: string; asset: string }
    }
  },
  signal: AbortSignal,
) {
  const content = document.createElement('span')
  content.className = props.inline ? 'fr-media fr-audio-pill' : 'fr-media'
  host.replaceChildren(content)
  signal.addEventListener('abort', () => unmount(content), { once: true })
  render(content, createElement(AudioRow, props))
  return content
}

/** The name and size of a file, above or below what is in it. */
export function fileTitle({ path, size }: Pick<Entry, 'path' | 'size'>) {
  const title = document.createElement('span')
  title.className = 'fr-filename'
  // The size of a file that waits to be sent is not known yet.
  title.textContent = size ? `${basename(path)} · ${fileSize(size)}` : basename(path)
  return title
}

interface NoteOptions extends ImageOptions {
  /** Renders audio embeds as compact inline pills instead of full-width rows. */
  inline?: boolean
  /** Shows these buttons while the mouse is over the file. */
  showTools: ShowTools
  /** Takes a picture to the chat of the note, or a detail of it. */
  toChat?: (part: Pick<Quoted, 'file' | 'frame'>) => void
  /** Opens the file over the note. */
  expand?: () => void
}

/** Shows a file of the vault. With options it is part of a note, without them it has the page for itself. */
export async function asset(
  host: HTMLElement,
  entry: Entry,
  assetURL: Vault['assetURL'],
  signal: AbortSignal,
  options?: NoteOptions,
  voice?: { notes: VoiceNotes; note?: string },
) {
  const name = basename(entry.path)
  const type = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? ''
  const image = imagePath.test(name)
  // A raw <img> never opts an HTML asset into scripts, also not in a note that another one shows.
  const html = htmlPath.test(name) && (!options || options.allowHtml)
  const audio = audioPath.test(name)
  const video = videoPath.test(name)
  // A video in a note is a picture. On a page of its own it plays in place.
  const still = image || (video && !!options)
  const paged = pdfPath.test(name)
  const nameless = !image && !html && !audio && !video && !paged
  const content = document.createElement('span')
  content.className = 'fr-media'
  host.replaceChildren(content)
  let actions: HTMLElement | undefined
  // A sound says and does all of that in its one line. In a note, a file that shows what is in
  // it needs no name.
  if (options ? nameless : !audio) {
    actions = document.createElement('span')
    actions.className = 'fr-actions'
    actions.append(fileTitle(entry))
    host.append(actions)
  }
  if (nameless) content.classList.add('fr-file')
  let download: (() => void) | undefined
  function showTools(...pager: HTMLElement[]) {
    // Pictures and sounds have their own.
    if (!options || still || audio) return
    const subject = paged ? 'PDF' : html ? 'page' : 'file'
    const { open, expand } = options
    options.showTools(
      subject,
      ...pager,
      ...fileButtons(name, open, download, expand && { subject, act: expand }),
    )
  }
  showTools()
  async function load() {
    const url = await assetURL(entry.id)
    signal.throwIfAborted()
    download = () => saveAsset(name, url)
    if (options) showTools()
    else actions?.append(action('Download', download))
    return url
  }
  async function loadStill() {
    const url = await load()
    if (image && entry.size > (type === 'svg' ? largestSvg : largestPicture)) throw tooLarge('image')
    if (type !== 'svg') return url
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    })
    if (!response.ok) throw unavailable('image')
    return svgImage(await response.text(), signal)
  }
  try {
    if (still) {
      const src = loadStill()
      picture(
        content,
        src,
        {
          alt: options?.alt || name,
          width: options?.width || 0,
          video,
          file: entry.id,
          key: entry.hash || entry.id,
          size: entry.width && entry.height ? [entry.width, entry.height] : undefined,
          open: options?.open,
          edit: options?.edit,
          comment: options?.comment,
          chat: image && options?.toChat ? (frame) => options.toChat!({ file: entry.id, frame }) : undefined,
          frames: editablePicture.test(name),
          draw: /^(?:png|jpe?g|webp)$/.test(type) ? options?.draw : undefined,
        },
        signal,
      )
      // The picture says itself what is wrong with it.
      await src.catch(() => {})
      return
    }
    const url = await load()
    if (html) {
      if (entry.size > htmlLimit) throw tooLarge('page')
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      })
      if (!response.ok) throw unavailable('page')
      const source = await response.text()
      signal.throwIfAborted()
      const frame = htmlPreview(source, options?.connectData)
      frame.title = options?.alt || name
      content.replaceChildren(frame)
    } else if (audio) {
      const { open, comment, asLink, remove, inline, alt } = options ?? {}
      const words = voice?.note && { notes: voice.notes, note: voice.note, asset: entry.id }
      const save = () => saveAsset(name, url)
      const actions = { download: save, open, comment, asLink, remove, voice: words || undefined }
      if (inline) content.classList.add('fr-audio-pill')
      signal.addEventListener('abort', () => unmount(content), { once: true })
      render(content, createElement(AudioRow, { name, label: alt, url, inline, actions }))
      if (voice) transcription(content, entry, voice.notes, signal, voice.note)
    } else if (video) {
      const player = document.createElement('video')
      player.controls = true
      player.preload = 'metadata'
      player.setAttribute('aria-label', name)
      player.onerror = () => showError(content, unplayable)
      signal.addEventListener('abort', () => unload(player), { once: true })
      player.src = url
      content.replaceChildren(player)
    } else if (paged) {
      if (entry.size > largestPdf) throw tooLarge('PDF')
      const showPager = (pager: HTMLElement[]) => {
        if (options) return showTools(...pager)
        const row = document.createElement('span')
        row.className = 'fr-actions'
        row.append(...pager)
        content.before(row)
      }
      // It has no text to select here.
      content.ondblclick = (event) => {
        if (!options?.expand) return
        event.preventDefault()
        event.stopPropagation()
        options.expand()
      }
      await pdf(content, url, name, signal, showPager)
    }
  } catch (error) {
    if (!signal.aborted) showError(content, error)
  }
}

export function previewAsset(
  host: HTMLElement,
  entry: Entry,
  assetURL: Vault['assetURL'],
  notes?: VoiceNotes,
) {
  const controller = new AbortController()
  host.classList.add('fr-widget', 'fr-asset')
  arriveSoftly(host, controller.signal)
  const frame = document.createElement('span')
  frame.className = 'fr-frame'
  const body = document.createElement('span')
  body.className = 'fr-body'
  frame.append(body)
  host.replaceChildren(frame)
  // The file is all that there is.
  const sizes = new PreviewSizes(entry.id, ' ')
  const resize = resizable(frame, {
    kind: 'asset',
    shaped: picturePath.test(entry.path),
    size: sizes.get(0, 'asset'),
    save: (size) => sizes.set(0, 1, 'asset', size),
  })
  sizes.listen(() => resize(sizes.get(0, 'asset')))
  const unwatch = sizes.watch()
  void asset(body, entry, assetURL, controller.signal, undefined, notes && { notes })
  return () => {
    controller.abort()
    unwatch()
    host.classList.remove('fr-widget', 'fr-asset')
    host.replaceChildren()
  }
}
