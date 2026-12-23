import { requestImage, sendImageComment } from '../api'
import { extract } from '../editor/drawingFile'
import type { Picture } from '../editor/drawing'
import { primeImage } from '../editor/compile'
import { relative, attachmentFolder } from '../vault/paths'
import type { Drawing, Entry, ImageComment, Thread } from '../api'
import type { Vault } from '../sync/types'
import type { AssistantProps } from './types'
import { matches } from '../markdown/passages'
import { abortable } from './abortable'
import { imageTarget, isImageReference } from '../editor/imageReference'

// What the server accepts.
const sizeLimit = 16 * 1024 ** 2
// As many earlier comments as the server takes (internal/ai/image_comment.go).
const imageHistory = 200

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
  work: (tools: typeof import('../editor/drawing'), picture: Picture) => Promise<T>,
) {
  const tools = await import('../editor/drawing')
  const picture = await tools.openPicture(entry, entries, assetURL, signal)
  try {
    return await work(tools, picture)
  } finally {
    URL.revokeObjectURL(picture.url)
  }
}

// Marks saved with a drawing, so a comment can ask to move or delete them.
async function savedMarks(vault: Vault, entry: Entry, signal: AbortSignal) {
  const response = await fetch(await vault.assetURL(entry.id), { signal })
  if (!response.ok) throw new Error('The picture could not be loaded.')
  if (!extract(new Uint8Array(await response.arrayBuffer()))) return
  return withPicture(vault, entry, signal, async ({ describe }, { objects, image }) =>
    objects.length ? describe(objects, image) : undefined,
  )
}

// Draw on the original below an earlier drawing. Without any marks left, the
// original itself takes the place of the drawing.
function draw(vault: Vault, entry: Entry, drawing: Drawing, signal: AbortSignal) {
  return withPicture(vault, entry, signal, async ({ change, renderPicture }, picture) => {
    const objects = change(picture.objects, drawing, picture.image)
    return objects.length ? renderPicture(picture, objects) : picture.base
  })
}

export async function commentOnImage(
  current: () => AssistantProps | undefined,
  thread: Thread,
  original: Entry,
  prompt: string,
  signal: AbortSignal,
  onEdit?: () => void,
) {
  // Recheck the source after each network step. A rename or sync can change
  // what the very same relative link resolves to while the model is running.
  function check() {
    signal.throwIfAborted()
    const props = current()
    const doc = props?.vault.doc
    const live = doc?.threads.find((t) => t.id === thread.id)
    const target = props && doc && imageTarget(thread.quote, doc.path, props.vault.entries)
    if (
      !props ||
      !doc ||
      doc.id !== thread.documentId ||
      !live ||
      live.status !== 'open' ||
      live.quote !== thread.quote ||
      !matches(doc.text, live) ||
      !target ||
      target.entry.id !== original.id ||
      target.entry.hash !== original.hash
    )
      throw new Error('The image or passage changed. Reopen the image to try again.')
    return { props, doc, target }
  }
  const { props } = check()
  const marks = await savedMarks(props.vault, original, signal)
  check()
  const comment: ImageComment = {
    prompt,
    source: { id: original.id, hash: original.hash },
    history: thread.messages.slice(-imageHistory).map(({ author, text }) => ({ author, text })),
    marks,
  }
  const decision = await sendImageComment(comment, signal)
  const { props: live } = check()
  if (decision.reply !== undefined)
    return {
      reply: decision.reply,
      edits: decision.layout
        ? [
            {
              from: thread.from,
              to: thread.to,
              expected: thread.quote,
              replacement: thread.quote,
              layout: decision.layout,
            },
          ]
        : [],
    }
  let result: File | Entry
  if (decision.draw) {
    onEdit?.()
    result = await draw(live.vault, original, decision.draw, signal)
  } else {
    const model = props.session.ai.imageModel
    if (!model || model !== live.session.ai.imageModel)
      throw new Error('Check the image model in Settings and try again.')
    onEdit?.()
    const blob = await requestImage({ prompt: decision.edit ?? '', model, source: comment.source }, signal)
    if (!['image/png', 'image/jpeg'].includes(blob.type)) throw new Error('Invalid image response.')
    result = new File([blob], 'Edited image.' + blob.type.split('/')[1], { type: blob.type })
  }
  const before = check()
  const copy =
    result instanceof File
      ? await before.props.vault.upload(result, attachmentFolder(props.session.assets, before.doc.path))
      : result
  // Warm the URL under the final content hash. A pending upload can still
  // be previewed from the outbox if the connection drops.
  if (!copy.hash) await abortable(before.props.vault.sync(), signal).catch(() => {})
  const { from, to } = before.target
  const replacement = before.target.replace(copy.path)
  const preview = replacement.replace(/\r\n?/g, '\n')
  check()
  try {
    await primeImage(preview, await before.props.vault.assetURL(copy.id), signal)
  } catch {
    // Let the standard preview display any loading error.
  }
  const { doc, props: latest } = check()
  if (
    doc.path !== before.doc.path ||
    imageTarget(replacement, doc.path, latest.vault.entries)?.entry.id !== copy.id
  )
    throw new Error('The note or edited copy moved. Reopen the image to try again.')
  return {
    reply:
      result instanceof File
        ? `[Original image](${relative(doc.path, original.path)}) · [Edited copy](${relative(doc.path, copy.path)})`
        : `Removed the drawing. [Original image](${relative(doc.path, copy.path)})`,
    edits: [
      // Keep the occurrence's resize handles anchored across the edit.
      {
        from: thread.from + from,
        to: thread.from + to,
        expected: thread.quote.slice(from, to),
        replacement: before.target.link(copy.path),
      },
    ],
  }
}
