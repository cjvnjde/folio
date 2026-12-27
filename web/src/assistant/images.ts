import { extract, isUnedited } from '../editor/drawing/drawingFile'
import { shownPart } from '../editor/drawing/pictureLayout'
import type { Picture } from '../editor/drawing/drawing'
import { primeImage } from '../editor/render/compile'
import { loadPart } from '../lib/lazyPart'
import { relative, attachmentFolder } from '../vault/paths'
import type { Drawing, Entry, ProposedEdit } from '../api'
import type { Vault } from '../sync/types'
import type { AssistantProps } from './types'
import { imageTarget, isImageReference } from '../editor/media/imageReference'

// What the server accepts.
const sizeLimit = 16 * 1024 ** 2

/**
 * The image that a passage consists of. Without its file, the assistant cannot
 * look at it. Undefined for any other passage.
 */
export function commentImage(quote: string, path: string, entries: Entry[]): { file?: Entry } | undefined {
  const file = imageTarget(quote, path, entries)?.entry
  if (file?.hash && file.size <= sizeLimit) return { file }
  return file || isImageReference(quote) ? {} : undefined
}

// Open the picture with the drawing tools, which load Fabric.js on demand.
async function withPicture<T>(
  { entries, assetURL }: Vault,
  entry: Entry,
  signal: AbortSignal,
  work: (tools: typeof import('../editor/drawing/drawing'), picture: Picture) => Promise<T>,
) {
  const tools = await loadPart(import('../editor/drawing/drawing'))
  const picture = await tools.openPicture(entry, entries, assetURL, signal)
  try {
    return await work(tools, picture)
  } finally {
    URL.revokeObjectURL(picture.url)
  }
}

/** The marks saved with a drawing, so that a comment can ask to move or delete them. */
export async function savedMarks(vault: Vault, entry: Entry, signal: AbortSignal) {
  const response = await fetch(await vault.assetURL(entry.id), { signal })
  if (!response.ok) throw new Error('The picture could not be loaded.')
  if (!extract(new Uint8Array(await response.arrayBuffer()))) return
  return withPicture(vault, entry, signal, async ({ describe }, { edits, size }) =>
    edits.objects.length ? describe(edits.objects, shownPart(size, edits.layout)) : undefined,
  )
}

// Draw on the original below earlier marks. When nothing of all edits is left, the
// original itself takes the place of the copy.
function draw(vault: Vault, entry: Entry, drawing: Drawing, signal: AbortSignal) {
  return withPicture(vault, entry, signal, async ({ change, renderPicture }, picture) => {
    const { edits, size } = picture
    const { layout } = edits
    const next = { objects: change(edits.objects, drawing, shownPart(size, layout)), layout }
    return isUnedited(next) ? picture.base : renderPicture(picture, next)
  })
}

/** The edit that draws on the picture of a comment as the assistant asks, and links to both files. */
export async function drawOn(
  { vault, session }: AssistantProps,
  path: string,
  original: Entry,
  { draw: drawing, from, expected: quote }: ProposedEdit,
  signal: AbortSignal,
) {
  const result = await draw(vault, original, drawing!, signal)
  signal.throwIfAborted()
  const file = result instanceof File ? result : undefined
  const copy = file ? await vault.upload(file, attachmentFolder(session.assets, path)) : (result as Entry)
  const target = imageTarget(quote, path, vault.entries)
  if (!target) throw new Error('The picture changed. Open it again to try once more.')
  const link = (label: string, to: Entry) => `[${label}](${relative(path, to.path)})`
  const edit: ProposedEdit = {
    from: from + target.from,
    to: from + target.to,
    expected: quote.slice(target.from, target.to),
    replacement: target.link(copy.path),
  }
  return {
    edit,
    links: file
      ? `${link('Original image', original)} · ${link('Edited copy', copy)}`
      : `Removed the drawing. ${link('Original image', copy)}`,
  }
}

/** Loads the picture that a changed passage shows, so that it takes the place of the old one at once. */
export async function warmUp({ vault }: AssistantProps, path: string, quote: string, signal: AbortSignal) {
  const copy = imageTarget(quote, path, vault.entries)?.entry
  if (!copy) return
  try {
    await primeImage(quote.replace(/\r\n?/g, '\n'), await vault.assetURL(copy.id), signal)
  } catch {
    // The page shows what is wrong with it.
  }
}
