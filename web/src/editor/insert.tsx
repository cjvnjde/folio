import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import type { ImageRequest } from '../types'
import { request } from '../api'
import { hiddenAt, pastPrefix } from './edges'
import { rememberPicture, videoPath } from './embeds'
import { leaveEquation } from './equation'
import { setOpen } from './folds'
import { formatSelection, formatting } from './format'
import { aboutVideo, hostedVideo, loadImage } from './hosted'
import { mediaPad, placeMedia } from './input'
import { linkAddress, webAddress } from './linkEditor'
import { sampleChart } from './liveChart'
import { revealBlock } from './reveal'
import { videoSize } from './video'

export const newTable = '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |'
const templates = {
  view: [
    '```folio-view\nsource: notes\nlayout: table\ncolumns: [note, status, tags]\nsort: note\n```',
    undefined,
  ],
  table: [newTable, undefined],
  code: ['```\n\n```', ''],
  diagram: ['```mermaid\nflowchart LR\n  A --> B\n```', 'A --> B'],
  html: ['```html-embed\n<p>Hello</p>\n```', 'Hello'],
  math: ['$$\nx^2\n$$', 'x^2'],
  divider: ['---', undefined],
  // A note, with the caret in its first line of text.
  callout: ['> [!NOTE]\n> ', 12],
} as const
const details = '<details><summary>'

function insertionPoint(state: EditorState) {
  const pos = state.selection.main.to
  // A cursor in a fence or table must not split its source in two.
  let node = syntaxTree(state).resolve(pos, -1)
  while (node.parent && node.parent.name !== 'Document') node = node.parent
  const end = /^(FencedCode|FrameCode|Table|HTMLBlock|FrameBlock|DisplayMath)$/.test(node.name)
    ? node.to
    : pos
  return state.doc.lineAt(end).to
}

class Slot extends WidgetType {
  readonly host = document.createElement('div')
  // Waiting for a file or the provider: stays where it is.
  busy = false
  private resize?: ResizeObserver
  toDOM(view: EditorView) {
    this.resize = new ResizeObserver(() => view.requestMeasure())
    this.resize.observe(this.host)
    return this.host
  }
  destroy() {
    this.resize?.disconnect()
  }
  get estimatedHeight() {
    return 400
  }
}

const place = StateEffect.define<{ pos: number; widget: Slot } | null>()
// Keep a pending upload out of Markdown, autosave and undo history. Its position
// follows edits while the user writes elsewhere or waits for the provider.
export const imageSlot = StateField.define<{ pos: number; widget: Slot } | null>({
  create: () => null,
  update(slot, tr) {
    for (const effect of tr.effects) if (effect.is(place)) return effect.value
    if (!slot || !tr.docChanged) return slot
    const pos = tr.newDoc.lineAt(tr.changes.mapPos(slot.pos, 1)).to
    return { ...slot, pos }
  },
  provide: (field) =>
    EditorView.decorations.from(field, (slot) =>
      slot
        ? Decoration.set(Decoration.widget({ widget: slot.widget, block: true, side: 1 }).range(slot.pos))
        : Decoration.none,
    ),
})

// Returns the element to fill, or nothing while an earlier picture is on its way.
export function showImage(view: EditorView) {
  const pending = view.state.field(imageSlot)
  const slot = pending?.widget.busy ? pending : { pos: insertionPoint(view.state), widget: new Slot() }
  view.dispatch({ effects: [place.of(slot), EditorView.scrollIntoView(slot.pos, { y: 'center' })] })
  return slot === pending ? undefined : slot.widget.host
}

export function dropImage(view: EditorView, focus = true) {
  view.dispatch({ effects: place.of(null) })
  if (focus) view.focus()
}

// Puts attached pictures where their slot is, unless the slot was closed.
export function fillImage(view: EditorView, links: string) {
  const slot = view.state.field(imageSlot)
  if (!slot || !view.dom.isConnected) return
  put(view, slot.pos, links, undefined, true)
}

// A file name, and so the alt text, from the first words of a prompt.
export function pictureName(prompt: string) {
  const words = prompt
    .replace(/[^\p{L}\p{N}\p{M} ,'’-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const name = words.length > 60 ? words.slice(0, 61).replace(/\s+\S*$/, '').slice(0, 60) : words
  return name.replace(/[ ,'’-]+$/, '') || 'Generated image'
}

export async function generateImage(prompt: string, model: string, signal: AbortSignal, shape = '') {
  const response = await request('/api/ai/images', {
    method: 'POST',
    signal,
    body: JSON.stringify({ prompt: prompt.trim() + shape, model } satisfies ImageRequest),
  })
  const blob = await response.blob()
  signal.throwIfAborted()
  return new File([blob], `${pictureName(prompt)}.${blob.type.split('/')[1]}`, { type: blob.type })
}

// The Markdown for an image or a video on the web, once it turns out to load.
export async function linkPicture(link: string) {
  const typed = linkAddress(webAddress(link.trim(), () => false))
  if (!/^https?:\/\//i.test(typed) || !URL.canParse(typed)) throw new Error('Enter a web address, such as https://…')
  const url = new URL(typed)
  if (url.username || url.password) throw new Error('A link with a password in it can’t be used.')
  const hosted = hostedVideo(url.href)
  let label = ''
  if (hosted) label = (await aboutVideo(hosted)).title ?? ''
  else {
    const video = videoPath.test(url.pathname)
    const size = video
      ? await videoSize(url.href, 10_000)
      : await loadImage(url.href).then(
          (image) => [image.naturalWidth, image.naturalHeight] as const,
          () => undefined,
        )
    if (!size || (video && !size[0]))
      throw new Error(video ? 'This video can’t be loaded.' : 'This link doesn’t lead to an image or a video.')
    rememberPicture(url.href, ...size)
    label = url.pathname.slice(url.pathname.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
    try {
      label = decodeURIComponent(label)
    } catch {
      // Not every address is encoded text.
    }
  }
  label = (label || url.hostname).replace(/\s+/g, ' ').trim()
  return `![${label.replace(/[[\]\\]/g, '\\$&')}](${url.href})`
}

// Selects some of the new text, or puts the caret at an offset in it. Returns
// where a new block starts.
function put(view: EditorView, pos: number, text: string, select?: string | number, image = false) {
  const line = view.state.doc.lineAt(pos)
  // An image placed in a list stays inside its item, on its own line.
  const pad = image && line.length ? mediaPad(view.state, pos) : ''
  if (pad && !pad.trim()) {
    const placed = placeMedia(view.state, pos, pos, text)
    view.dispatch({
      changes: placed.changes,
      effects: place.of(null),
      selection: { anchor: placed.anchor },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.insert',
      scrollIntoView: true,
    })
    view.focus()
    return
  }
  const prefix = line.length
    ? '\n\n'
    : line.number > 1 && view.state.doc.line(line.number - 1).length
      ? '\n'
      : ''
  const suffix =
    line.number === view.state.doc.lines || view.state.doc.line(line.number + 1).length ? '\n\n' : '\n'
  const insert = prefix + text + suffix
  const start = pos + prefix.length
  const anchor =
    select === undefined
      ? pos + insert.length
      : start +
        (typeof select === 'number' ? select : select ? text.indexOf(select) : text.indexOf('\n') + 1)
  const length = typeof select === 'string' ? select.length : 0
  view.dispatch({
    changes: { from: pos, insert },
    effects: image ? place.of(null) : length ? revealBlock.of(anchor) : undefined,
    selection: { anchor, head: anchor + length },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
  return start
}

// A new block starts open, with the caret in its title.
function insertDetails(view: EditorView) {
  put(view, insertionPoint(view.state), details + '</summary>\n\n\n\n</details>', details.length)
  const line = view.state.selection.main.head - details.length
  view.dispatch({ effects: setOpen.of({ line, open: true }) })
}

const rawBlock =
  /^(?:FencedCode|CodeBlock|FrameCode|FrameBlock|Table|HTMLBlock|DisplayMath|Frontmatter|CommentBlock)$/
const rawInline =
  /^(?:InlineCode|InlineMath|Link|Image|URL|Autolink|Wiki|WikiEmbed|Footnote|HTMLTag|NoteComment|Comment)$/

// The selected words as LaTeX, without the backslashes that Live Preview hides.
// Empty when nothing is selected, or when the words hold other Markdown.
function selectedFormula(state: EditorState, from: number, to: number) {
  let text = state.sliceDoc(from, to)
  let plain = !/[$\n]/.test(text)
  const escapes: number[] = []
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      if (node.from >= to || node.to <= from) return
      if (node.name === 'Escape' && node.from >= from) escapes.unshift(node.from - from)
      else if (node.from > from || node.to < to) plain = false
    },
  })
  if (!plain) return ''
  if (state.facet(formatting)) for (const at of escapes) text = text.slice(0, at) + text.slice(at + 1)
  return text.trim()
}

// Goes into the text at the caret, open for editing, or replaces the selected
// words. In a block that shows its text as written, it goes below the block.
function insertEquation(view: EditorView) {
  leaveEquation(view)
  const { state } = view,
    { main } = state.selection
  const sample = 'x^2'
  let to = pastPrefix(state, main.to)
  let formula = selectedFormula(state, main.from, main.to)
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(to, -1); node; node = node.parent) {
    if (rawBlock.test(node.name)) return put(view, state.doc.lineAt(node.to).to, `$${sample}$`, sample)
    if (!rawInline.test(node.name) || node.from >= to || to >= node.to) continue
    to = node.to
    formula = ''
  }
  if (hiddenAt(state, to, 'to') || hiddenAt(state, to, 'from'))
    return put(view, insertionPoint(state), `$${sample}$`, sample)
  const from = formula ? main.from : to
  // A dollar sign or a digit right beside it would change what `$` means.
  const before = /[$\\]/.test(state.sliceDoc(Math.max(0, from - 1), from)) ? ' ' : '',
    after = /[$\d]/.test(state.sliceDoc(to, to + 1)) ? ' ' : ''
  const start = from + before.length + 1
  view.dispatch({
    changes: { from, to, insert: `${before}$${formula || sample}$${after}` },
    selection: formula ? { anchor: start + formula.length + 1 } : { anchor: start, head: start + sample.length },
    effects: formula ? undefined : revealBlock.of(start),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.insert',
    scrollIntoView: true,
  })
  view.focus()
}

export function insertBlock(
  view: EditorView,
  kind: keyof typeof templates | 'chart' | 'details' | 'equation' | 'inlineCode',
) {
  if (kind === 'equation') return insertEquation(view)
  if (kind === 'inlineCode') {
    view.dispatch(formatSelection(view.state, 'code'))
    view.focus()
    return
  }
  if (kind === 'details') return insertDetails(view)
  if (kind === 'chart') return put(view, insertionPoint(view.state), sampleChart(view.state))
  const [text, select] = templates[kind]
  return put(view, insertionPoint(view.state), text, select)
}
