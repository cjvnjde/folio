import type { Revision } from '../api'
import { saveFile } from '../lib/saveFile'
import { canvasPath, textLook } from '../vault/fileTypes'
import { basename } from '../vault/paths'
import { asset, fileTitle, saveAsset } from './asset'
import { action, showError } from './blockTools'
import { readText, showText } from './textFile'
import { whiteboard } from './whiteboard'
import './render.css'

interface Version {
  row: Revision
  /** Where the content of this version is. */
  url: string
  /** The text, if it is known already. */
  text?: string
  /** Whether the text is another one than at the address. */
  other?: boolean
}

/** Shows an older version of a file like its page does, but only to look at. */
export function renderFile(host: HTMLElement, { row, url, text, other }: Version) {
  const controller = new AbortController()
  const { signal } = controller
  // What a canvas or preview remembers about the file belongs to the newest version.
  const entry = { ...row, id: `${row.id}@${row.revision}` }
  const assetURL = async () => url
  const look = textLook(row)
  const canvas = canvasPath.test(row.path)
  host.classList.toggle('fr-asset', !look && !canvas)
  if (!look && !canvas) {
    void asset(host, entry, assetURL, signal)
    return () => controller.abort()
  }
  const name = basename(row.path)
  const header = document.createElement('span')
  header.className = 'fr-actions'
  const download = () => (other ? saveFile(name, new Blob([text ?? ''])) : saveAsset(name, url))
  const tools = document.createElement('span')
  tools.className = 'fr-version-tools'
  tools.append(action('Download', download))
  header.append(fileTitle(other ? { ...row, size: 0 } : row), tools)
  const body = document.createElement('span')
  body.className = 'fr-projection'
  host.replaceChildren(header, body)
  const draw = async () => {
    const showTools = (_: string, ...buttons: HTMLButtonElement[]) => tools.prepend(...buttons)
    if (canvas) return whiteboard(body, entry, { props: { assetURL }, signal, showTools })
    const content = text ?? (await readText(entry.id, assetURL, signal))
    // A window is smaller while it opens, and the columns of a table would stay too narrow.
    const opening = host.closest('dialog')?.getAnimations() ?? []
    await Promise.allSettled(opening.map(({ finished }) => finished))
    signal.throwIfAborted()
    await showText(body, row, content, signal, { rest: 'Download it to see all of it.' })
  }
  draw().catch((error: unknown) => {
    if (!signal.aborted) showError(body, error)
  })
  return () => controller.abort()
}
