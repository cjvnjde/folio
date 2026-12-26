import { createElement } from 'react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { LoadError } from '../../lib/lazyPart'
import { decode } from '../../lib/text'
import type { Vault } from '../../sync/types'
import { basename } from '../../vault/paths'
import { textLook } from '../../vault/fileTypes'
import { saveAsset } from '../media/asset'
import { fileButtons, showError, showTools } from '../parts/blockTools'
import { codeText } from './codeText'
import { expand } from '../full/openFile'
import type { Context } from '../render/markup'
import { render, unmount } from '../parts/reactWidget'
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

interface TextOptions extends Partial<ConstructorParameters<typeof TableFile>[1]> {
  /** Where to find all of a long text. */
  rest?: string
}

/** Shows the text of a file: a table as such, which it returns, and other text with its colors. */
export async function showText(
  host: HTMLElement,
  entry: Pick<Entry, 'path' | 'size'>,
  text: string,
  signal: AbortSignal,
  { rest, save, onError }: TextOptions = {},
) {
  const name = basename(entry.path)
  if (textLook(entry) !== 'table') {
    const content = await codeText(name, text, rest)
    if (!signal.aborted) host.replaceChildren(...content)
    return
  }
  const { FileTable } = await import('./FileTable').catch((error: unknown) => {
    throw new LoadError(error)
  })
  signal.throwIfAborted()
  const file = new TableFile(text, { tabs: /\.tsv$/i.test(name), save, onError })
  signal.addEventListener('abort', () => unmount(host), { once: true })
  render(host, createElement(FileTable, { file, name }))
  return file
}

/** A text file in a note. A table can be changed in place, and other text once it is expanded. */
export async function textFile(host: HTMLElement, entry: Entry, open: () => void, ctx: Context) {
  const { props, signal, lookups } = ctx
  const { assetURL, editAsset, onError } = props
  const { id, path } = entry
  const name = basename(path)
  host.className = 'fr-text fr-preview'
  host.role = 'group'
  host.ariaLabel = name
  const body = document.createElement('span')
  body.className = 'fr-projection'
  host.replaceChildren(body)
  async function download() {
    try {
      saveAsset(name, await assetURL(id))
    } catch (error) {
      onError?.(errorMessage(error))
    }
  }
  const subject = textLook(entry) === 'table' ? 'table' : 'file'
  showTools(
    host,
    ctx.showTools,
    subject,
    fileButtons(
      name,
      open,
      () => void download(),
      ctx.editEmbed && { subject, act: () => expand(host, entry) },
    ),
  )
  try {
    const file = await showText(body, entry, await readText(id, assetURL, signal), signal, {
      // What a note shows of another one stays as it is.
      save: ctx.editEmbed && editAsset && ((change) => editAsset(id, async (now) => change(now))),
      onError,
    })
    if (!file) return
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
