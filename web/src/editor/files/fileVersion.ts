import type { Revision } from '../../api'
import { demo } from '../../lib/demo'
import { saveFile } from '../../lib/saveFile'
import { canvasPath, sheetPath, textLook } from '../../vault/fileTypes'
import { basename } from '../../vault/paths'
import { asset, fileTitle, saveAsset } from '../media/asset'
import { action, showError, unavailable } from '../parts/blockTools'
import { readText, showText } from './textFile'
import { sheetWindow } from '../sheet/sheet'
import { whiteboard } from '../whiteboard/whiteboard'
import '../render/render.css'

interface Version {
  row: Revision
  /** Where the content of this version is. */
  url: string
  /** The text, if it is known already. */
  text?: string
  /** Whether the text is another one than at the address. */
  other?: boolean
}

async function loaded(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw unavailable('file')
  const copy = URL.createObjectURL(await response.blob())
  signal.addEventListener('abort', () => URL.revokeObjectURL(copy), { once: true })
  return copy
}

/** Shows an older version of a file like its page does, but only to look at. */
export function renderFile(host: HTMLElement, { row, url, text, other }: Version) {
  const controller = new AbortController()
  const { signal } = controller
  // What a canvas or preview remembers about the file belongs to the newest version.
  const entry = { ...row, id: `${row.id}@${row.revision}` }
  // A picture or a player can't ask the demo, which has no server.
  let address = url
  const ready = demo ? loaded(url, signal).then((copy) => (address = copy)) : Promise.resolve(url)
  ready.catch(() => {})
  const assetURL = () => ready
  const look = textLook(row)
  const canvas = canvasPath.test(row.path)
  const sheet = sheetPath.test(row.path)
  const shows = !!look || canvas || sheet
  host.classList.toggle('fr-asset', !shows)
  if (!shows) {
    void asset(host, entry, assetURL, signal)
    return () => controller.abort()
  }
  const name = basename(row.path)
  const header = document.createElement('span')
  header.className = 'fr-actions'
  const download = () => (other ? saveFile(name, new Blob([text ?? ''])) : saveAsset(name, address))
  const tools = document.createElement('span')
  tools.className = 'fr-version-tools'
  tools.append(action('Download', download))
  header.append(fileTitle(other ? { ...row, size: 0 } : row), tools)
  const body = document.createElement('span')
  body.className = 'fr-projection'
  host.replaceChildren(header, body)
  const draw = async () => {
    const showTools = (_: string, ...buttons: HTMLElement[]) => tools.prepend(...buttons)
    if (canvas) return whiteboard(body, entry, { props: { assetURL }, signal, showTools })
    if (sheet) return sheetWindow(body, entry, { props: { assetURL }, signal, showTools: () => {} }, { text })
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
