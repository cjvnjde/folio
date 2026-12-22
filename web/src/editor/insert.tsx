import { useEffect, useRef, useState } from 'react'
import { ImagePlus, LoaderCircle, Paperclip, Sparkles, X } from 'lucide-react'
import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import { StateEffect, StateField, type EditorState } from '@codemirror/state'
import { Decoration, EditorView, WidgetType } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import type { EditorProps, ImageRequest } from '../types'
import { request } from '../api'
import { CompactInput } from '../assistant/CompactInput'
import { imagePath } from './embeds'
import { hiddenAt, pastPrefix } from './edges'
import { leaveEquation } from './equation'
import { setOpen } from './folds'
import { formatSelection, formatting } from './format'
import { mediaPad, placeMedia } from './input'
import { sampleChart } from './liveChart'
import { revealBlock } from './reveal'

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
    return 184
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

export function showImage(view: EditorView) {
  const slot = view.state.field(imageSlot) ?? { pos: insertionPoint(view.state), widget: new Slot() }
  view.dispatch({ effects: [place.of(slot), EditorView.scrollIntoView(slot.pos, { y: 'center' })] })
  return slot.widget.host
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

export function ImagePlaceholder({
  view,
  model,
  attach,
  close,
}: {
  view: EditorView
  model?: string
  attach: EditorProps['onFiles']
  close: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [prompt, setPrompt] = useState('')
  const [generate, setGenerate] = useState(false)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (!model) {
      if (generate) active.current?.abort()
      setGenerate(false)
    }
  }, [model, generate])

  function cancel() {
    active.current?.abort()
    view.dispatch({ effects: place.of(null) })
    close()
    view.focus()
  }
  async function insert(file?: File) {
    if (active.current || (!file && (!model || !prompt.trim()))) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setError('')
    setBusy(file ? 'Attaching…' : 'Generating…')
    try {
      if (!file) {
        const response = await request('/api/ai/images', {
          method: 'POST',
          signal,
          body: JSON.stringify({ prompt: prompt.trim(), model } satisfies ImageRequest),
        })
        const blob = await response.blob()
        signal.throwIfAborted()
        file = new File([blob], `Generated image.${blob.type.split('/')[1]}`, { type: blob.type })
      }
      if (!imagePath.test(file.name)) throw new Error('Choose a PNG, JPEG, GIF, WebP, SVG or AVIF image.')
      const link = await attach([file])
      const slot = view.state.field(imageSlot)
      if (signal.aborted || !slot || !view.dom.isConnected) return
      put(view, slot.pos, link.startsWith('!') ? link : '!' + link, undefined, true)
      close()
    } catch (reason) {
      if (!signal.aborted) setError((reason as Error).message)
    } finally {
      active.current = null
      setBusy('')
    }
  }
  return (
    <div
      className="image-slot"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault()
          cancel()
        }
        e.stopPropagation()
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (e.dataTransfer.files[0]) void insert(e.dataTransfer.files[0])
      }}
      onPaste={(e) => {
        if (!e.clipboardData.files[0]) return
        e.preventDefault()
        e.stopPropagation()
        void insert(e.clipboardData.files[0])
      }}
    >
      <button
        className="icon"
        title="Cancel image insertion"
        aria-label="Cancel image insertion"
        onClick={cancel}
      >
        <X />
      </button>
      <input
        ref={input}
        hidden
        type="file"
        accept="image/*"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void insert(file)
          e.target.value = ''
        }}
      />
      {busy ? (
        <span role="status">
          <LoaderCircle size={17} /> {busy}
        </span>
      ) : (
        <ImagePlus size={21} />
      )}
      {error && <span role="alert">{error}</span>}
      {!busy &&
        (generate && model ? (
          <CompactInput
            autoFocus
            placeholder="Generate an image"
            value={prompt}
            onChange={setPrompt}
            onSend={() => void insert()}
            sendLabel="Generate image"
            onEscape={() => setGenerate(false)}
          />
        ) : (
          <div className="image-actions">
            {model && (
              <button
                onClick={() => {
                  setError('')
                  setGenerate(true)
                }}
              >
                <Sparkles size={15} /> Generate
              </button>
            )}
            <button onClick={() => input.current?.click()}>
              <Paperclip size={15} /> Attach
            </button>
          </div>
        ))}
    </div>
  )
}
