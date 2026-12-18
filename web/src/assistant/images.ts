import { request } from '../api'
import { imagePath, resolve } from '../editor/embeds'
import { htmlImages } from '../editor/htmlImages'
import { markdownSupport } from '../editor/markdown'
import { relative } from '../paths'
import { attachmentFolder } from '../sync/model'
import type { AssistantProps, Entry, ImageRequest, Thread } from '../types'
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
  if (!span) return false
  return imagePath.test(span.target.split(/[?#]/, 1)[0]) || /^https?:\/\//i.test(span.target)
}

export function imageTarget(quote: string, path: string, entries: Entry[]) {
  const span = destination(quote)
  if (!span) return
  const { from, to, target, wiki, html } = span
  const found = resolve(target, wiki, path, entries)
  const entry = found[0]
  if (found.length !== 1 || entry.kind !== 'asset' || !/\.(png|jpe?g)$/i.test(entry.path)) return
  return {
    entry,
    replace(newPath: string) {
      const encoded = relative(path, newPath)
      const next = html ? encoded.replaceAll("'", '%27') : encoded
      const destination = wiki && !next.startsWith('../') ? './' + next : next
      return quote.slice(0, from) + destination + quote.slice(to)
    },
  }
}

export async function editImage(
  current: () => AssistantProps | undefined,
  thread: Thread,
  original: Entry,
  prompt: string,
  signal: AbortSignal,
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
  const body: ImageRequest = {
    prompt,
    model: props.session.ai.imageModel,
    source: { id: original.id, hash: original.hash },
  }
  const response = await request('/api/ai/images', { method: 'POST', body: JSON.stringify(body), signal })
  const blob = await response.blob()
  if (!['image/png', 'image/jpeg'].includes(blob.type)) throw new Error('Invalid image response.')
  const before = check()
  const file = new File([blob], 'Edited image.' + blob.type.split('/')[1], { type: blob.type })
  const copy = await before.props.vault.upload(file, attachmentFolder(props.session.assets, before.doc.path))
  const { doc, target } = check()
  return {
    reply: `[Original image](${relative(doc.path, original.path)}) · [Edited copy](${relative(doc.path, copy.path)})`,
    edits: [
      { from: thread.from, to: thread.to, expected: thread.quote, replacement: target.replace(copy.path) },
    ],
  }
}
