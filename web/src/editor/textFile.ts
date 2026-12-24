import { createElement } from 'react'
import type { Entry } from '../api'
import { errorMessage } from '../lib/errors'
import { LoadError } from '../lib/lazyPart'
import { decode } from '../lib/text'
import type { Vault } from '../sync/types'
import { basename } from '../vault/paths'
import { textLook } from '../vault/fileTypes'
import { action, showError } from './blockTools'
import { codeText } from './codeText'
import type { Context } from './markup'
import { render, unmount } from './reactWidget'
import { TableFile } from './tableFile'

/** Reads a text file as it is in the vault now. */
export async function readText(id: string, assetURL: Vault['assetURL'], signal: AbortSignal) {
  const response = await fetch(await assetURL(id), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  })
  if (!response.ok) throw new Error('This file is unavailable.')
  const { text } = decode(await response.arrayBuffer())
  signal.throwIfAborted()
  return text
}

/**
 * A text file in a note, where it looks like another note would. A table can be changed in
 * place, and other text on the page of the file.
 */
export async function textFile(host: HTMLElement, entry: Entry, alt: string, open: () => void, ctx: Context) {
  const { props, signal, lookups } = ctx
  const { assetURL, editAsset, onError } = props
  const { id, path } = entry
  const name = basename(path)
  const isTable = textLook(entry) === 'table'
  ctx.showTools?.(isTable ? 'table' : 'file')
  host.className = 'fr-note'
  const header = document.createElement('span')
  header.className = 'fr-actions'
  const title = document.createElement('strong')
  // Folio itself writes the name without its ending.
  title.textContent = alt && !name.startsWith(alt) ? alt : name
  header.append(title, action('Open original', open))
  const body = document.createElement('span')
  body.className = 'fr-projection'
  host.replaceChildren(header, body)
  try {
    const text = await readText(id, assetURL, signal)
    if (!isTable) {
      const content = await codeText(name, text)
      if (!signal.aborted) body.replaceChildren(...content)
      return
    }
    const { FileTable } = await import('./FileTable').catch((error: unknown) => {
      throw new LoadError(error)
    })
    signal.throwIfAborted()
    const file = new TableFile(text, {
      tabs: /\.tsv$/i.test(name),
      // What a note shows of another one stays as it is.
      save: ctx.editEmbed && editAsset && ((change) => editAsset(id, async (now) => change(now))),
      onError,
    })
    signal.addEventListener('abort', () => unmount(body), { once: true })
    render(body, createElement(FileTable, { file, name }))
    let newest = 0
    lookups.follow(id, () => {
      const turn = ++newest
      readText(id, assetURL, signal).then(
        (text) => turn === newest && file.show(text),
        (error) => signal.aborted || onError?.(errorMessage(error)),
      )
    })
  } catch (error) {
    if (!signal.aborted) showError(body, error)
  }
}
