import { api, request } from '../api'
import { extract } from '../editor/annotations'
import type { Picture } from '../editor/drawing'
import { imagePath, isVideoLink, resolve } from '../editor/embeds'
import { htmlImages } from '../editor/htmlImages'
import { markdownSupport, wikiPath } from '../editor/markdown'
import { primeImage } from '../editor/render'
import { relative } from '../paths'
import { attachmentFolder } from '../sync/model'
import type {
  AssistantProps,
  Drawing,
  Entry,
  ImageComment,
  ImageDecision,
  ImageRequest,
  Thread,
  Vault,
} from '../types'
import { matches } from './changes'

// Accept only the exact image, never other content in the same passage.
function destination(quote: string) {
  if (quote.trimStart().startsWith('<')) {
    const [tag] = htmlImages(quote)
    if (!tag || quote.slice(0, tag.from).trim() || quote.slice(tag.to).trim()) return
    return { from: tag.start, to: tag.end, target: tag.src, wiki: false, html: true }
  }
  if (!quote.startsWith('![') || quote.length > 8192) return
  const node = markdownSupport.language.parser.parse(quote).topNode.firstChild?.firstChild
  if (!node || node.from !== 0 || node.to !== quote.length) return
  const wiki = node.name === 'WikiEmbed'
  const url = node.name === 'Image' ? node.getChild('URL') : undefined
  if (!wiki && !url) return
  const from = url?.from ?? 3
  const to = url?.to ?? (quote.includes('|') ? quote.indexOf('|') : quote.length - 2)
  const target = quote
    .slice(from, to)
    .replace(/^<|>$/g, '')
    .replace(/\\([\\()])/g, '$1')
  return { from, to, target, wiki, html: false }
}

// Don't route a request for an unsupported image through Markdown edits.
// A chat model can suggest styling that would leave the file unchanged.
export function isImageReference(quote: string) {
  const span = destination(quote)
  if (!span || isVideoLink(span.target)) return false
  return imagePath.test(span.target.split(/[?#]/, 1)[0]) || /^https?:\/\//i.test(span.target)
}

export function isVideoReference(quote: string) {
  const span = destination(quote)
  return !!span && isVideoLink(span.target)
}

export function imageTarget(quote: string, path: string, entries: Entry[], types = /\.(png|jpe?g)$/i) {
  const span = destination(quote)
  if (!span) return
  const { from, to, target, wiki, html } = span
  const found = resolve(target, wiki, path, entries)
  const entry = found[0]
  if (found.length !== 1 || entry.kind !== 'asset' || !types.test(entry.path)) return
  return {
    entry,
    from,
    to,
    link(newPath: string) {
      const encoded = relative(path, newPath)
      if (!wiki) return html ? encoded.replaceAll("'", '%27') : encoded
      const plain = wikiPath(decodeURIComponent(encoded))
      return plain.startsWith('../') ? plain : './' + plain
    },
    replace(newPath: string) {
      return quote.slice(0, from) + this.link(newPath) + quote.slice(to)
    },
  }
}

// Open the picture with the drawing tools, which load Fabric.js on demand.
async function withPicture<T>(
  { entries, assetURL }: Vault,
  entry: Entry,
  signal: AbortSignal,
  use: (tools: typeof import('../editor/drawing'), picture: Picture) => Promise<T>,
) {
  const tools = await import('../editor/drawing')
  const picture = await tools.openPicture(entry, entries, assetURL, signal)
  try {
    return await use(tools, picture)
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
    history: thread.messages.slice(-8).map(({ author, text }) => ({ author, text })),
    marks,
  }
  const decision = await api<ImageDecision>('/api/ai/image-comment', {
    method: 'POST',
    body: JSON.stringify(comment),
    signal,
  })
  const { props: live } = check()
  if ('reply' in decision)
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
  if ('draw' in decision) {
    onEdit?.()
    result = await draw(live.vault, original, decision.draw, signal)
  } else {
    const model = props.session.ai.imageModel
    if (!model || model !== live.session.ai.imageModel)
      throw new Error('Check the image model in Settings and try again.')
    onEdit?.()
    const body: ImageRequest = { prompt: decision.edit, model, source: comment.source }
    const response = await request('/api/ai/images', { method: 'POST', body: JSON.stringify(body), signal })
    const blob = await response.blob()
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
  if (!copy.hash) await before.props.vault.sync().catch(() => {})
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
