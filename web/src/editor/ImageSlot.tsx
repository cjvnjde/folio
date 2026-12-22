import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { ImagePlus, Paperclip, RectangleHorizontal, RectangleVertical, Sparkles, Square, X } from 'lucide-react'
import type { EditorView } from '@codemirror/view'
import { Send, TextInput } from '../assistant/feedback'
import type { EditorProps } from '../types'
import { picturePath, pictureTypes } from './embeds'
import { dropImage, fillImage, generateImage, imageSlot } from './insert'

const shapes = [
  { name: 'Landscape', Icon: RectangleHorizontal, ratio: 16 / 9, ask: 'landscape picture with a 16:9 aspect ratio' },
  { name: 'Square', Icon: Square, ratio: 1, ask: 'square picture with a 1:1 aspect ratio' },
  { name: 'Portrait', Icon: RectangleVertical, ratio: 3 / 4, ask: 'portrait picture with a 3:4 aspect ratio' },
]

// An empty frame where a picture will be. It takes files, or the words to
// generate one from; `prompt` starts with the words.
export function ImageSlot({
  view,
  prompt: direct,
  model,
  attach,
  close,
}: {
  view: EditorView
  prompt: boolean
  model?: string
  attach: EditorProps['onFiles']
  close: () => void
}) {
  const [asking, setAsking] = useState(direct)
  const [words, setWords] = useState('')
  const [shape, setShape] = useState(shapes[0])
  const [pending, setPending] = useState<{ controller: AbortController; status: string }>()
  const [error, setError] = useState('')
  const active = useRef<AbortController>(null)
  const root = useRef<HTMLDivElement>(null)
  const returning = useRef(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    const slot = view.state.field(imageSlot)
    if (slot) slot.widget.busy = !!pending
  }, [view, pending])
  // All of it stays clear of the chat bar, also once it has taken another shape.
  // The editor scrolls to the line above it in the next frame, so this comes after.
  useEffect(() => {
    const box = root.current!
    const show = () => box.scrollIntoView({ block: 'nearest' })
    const frame = requestAnimationFrame(show)
    void Promise.allSettled(box.getAnimations().map((motion) => motion.finished)).then(show)
    return () => cancelAnimationFrame(frame)
  }, [shape])
  useEffect(() => {
    if (model || !asking) return
    active.current?.abort()
    setAsking(false)
  }, [model, asking])

  function cancel(focus = true) {
    active.current?.abort()
    dropImage(view, focus)
    close()
  }
  // Back to where the prompt was opened from: the text, or the empty frame.
  function leave(focus = true) {
    if (direct) return cancel(focus)
    returning.current = focus
    setError('')
    setAsking(false)
  }
  async function fill(status: string, make: (signal: AbortSignal) => File[] | Promise<File[]>) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending({ controller, status })
    setError('')
    try {
      const link = await attach(await make(controller.signal))
      if (controller.signal.aborted) return
      fillImage(view, link)
      close()
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message)
      field.current?.focus()
    } finally {
      active.current = null
      setPending(undefined)
    }
  }
  function send() {
    if (model && words.trim())
      void fill('Generating…', async (signal) => [
        await generateImage(words, model, signal, `\n\nMake it a ${shape.ask}.`),
      ])
  }
  function use(list: FileList | null) {
    const files = Array.from(list ?? [])
    if (!files.length) return
    void fill('Attaching…', () => {
      if (!files.every((file) => picturePath.test(file.name)))
        throw new Error('Choose PNG, JPEG, GIF, WebP, SVG or AVIF images, or MP4, MOV, WebM or OGV videos.')
      return files
    })
  }
  return (
    <div
      ref={root}
      className={`image-slot${asking ? ' is-asking' : ''}${pending ? ' is-busy' : ''}`}
      style={{ '--ratio': (asking ? shape : shapes[0]).ratio } as CSSProperties}
      onMouseDown={(event) => {
        // Buttons and empty space keep the focus, and a phone's keyboard, in the prompt.
        if (!asking || event.target === field.current) return
        event.preventDefault()
        field.current?.focus()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        const empty = asking && event.key === 'Backspace' && !words
        if ((event.key !== 'Escape' && !empty) || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (asking && pending) pending.controller.abort()
        else if (asking) leave()
        else cancel()
      }}
      onBlur={(event) => {
        // An empty prompt goes away with the focus, but not when the window loses it.
        // Removing the field also takes its focus, in the middle of an editor update.
        const box = event.currentTarget
        if (!asking || words.trim() || pending || error) return
        setTimeout(() => {
          if (box.isConnected && document.hasFocus() && !box.contains(document.activeElement)) leave(false)
        })
      }}
      onDragOver={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        use(event.dataTransfer.files)
      }}
      onPaste={(event) => {
        event.stopPropagation()
        if (!event.clipboardData.files[0]) return
        event.preventDefault()
        use(event.clipboardData.files)
      }}
    >
      <button className="icon image-close" title="Cancel" aria-label="Cancel" onClick={() => cancel()}>
        <X />
      </button>
      {asking ? (
        <TextInput
          inputRef={field}
          autoFocus
          aria-label="Describe the image"
          placeholder="Describe the image…"
          value={words}
          readOnly={!!pending}
          send={send}
          onChange={(event) => setWords(event.target.value)}
        />
      ) : (
        <div className="image-choice" inert={!!pending}>
          <ImagePlus size={24} />
          <div className="image-actions">
            {model && (
              <button
                ref={(button) => {
                  if (button && returning.current) button.focus()
                  returning.current = false
                }}
                onClick={() => {
                  setError('')
                  setAsking(true)
                }}
              >
                <Sparkles size={15} /> Generate
              </button>
            )}
            <button onClick={() => picker.current?.click()}>
              <Paperclip size={15} /> Attach
            </button>
          </div>
          <input
            ref={picker}
            hidden
            type="file"
            multiple
            accept={pictureTypes}
            onChange={(event) => {
              use(event.target.files)
              event.target.value = ''
            }}
          />
        </div>
      )}
      <div className="image-tools">
        {asking && !pending && (
          <div className="image-shapes" role="group" aria-label="Shape">
            {shapes.map((item) => (
              <button
                key={item.name}
                className="icon"
                title={item.name}
                aria-label={item.name}
                aria-pressed={item === shape}
                onClick={() => setShape(item)}
              >
                <item.Icon />
              </button>
            ))}
          </div>
        )}
        <p role={error ? 'alert' : 'status'}>{error || pending?.status}</p>
        {asking && (
          <Send
            label="Generate image"
            pending={pending as Parameters<typeof Send>[0]['pending']}
            disabled={!words.trim() || !model}
            send={send}
          />
        )}
      </div>
    </div>
  )
}
