import { useEffect, useRef, useState, type CSSProperties } from 'react'
import {
  ImagePlus,
  Link,
  Paperclip,
  RectangleHorizontal,
  RectangleVertical,
  Sparkles,
  Square,
  X,
} from 'lucide-react'
import type { EditorView } from '@codemirror/view'
import { forInputMethod } from '../../ui/inputMethod'
import { Send } from '../../ui/Send'
import { TextInput } from '../../ui/TextInput'
import type { EditorProps } from '../types'
import { picturePath, pictureTypes } from '../../vault/fileTypes'
import { linkPicture } from './newPicture'
import { dropImage, fillImage, fillLeft, imagePlace, imageSlot } from './pictureSlot'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'

const shapes = [
  {
    name: 'Landscape',
    Icon: RectangleHorizontal,
    ratio: 16 / 9,
    ask: 'landscape picture with a 16:9 aspect ratio',
  },
  { name: 'Square', Icon: Square, ratio: 1, ask: 'square picture with a 1:1 aspect ratio' },
  {
    name: 'Portrait',
    Icon: RectangleVertical,
    ratio: 3 / 4,
    ask: 'portrait picture with a 3:4 aspect ratio',
  },
]

// What the frame asks for in words: a picture to generate, or a link to one.
export type Ask = 'generate' | 'linked'
const fields = {
  generate: { label: 'Describe the image', send: 'Generate image' },
  linked: { label: 'Image or video link', send: 'Insert from link' },
}

// An empty frame where a picture will be. It takes files, a link, or the words
// to generate one from; `ask` starts with one of the last two.
export function ImageSlot({
  view,
  ask: direct,
  model,
  attach,
  paint,
  close,
}: {
  view: EditorView
  ask?: Ask
  model?: string
  attach: EditorProps['onFiles']
  paint: EditorProps['onPaint']
  close: () => void
}) {
  const [asking, setAsking] = useState(direct)
  // Going back to the empty frame keeps what was typed in each field.
  const [typed, setTyped] = useState({ generate: '', linked: '' })
  const words = asking ? typed[asking] : ''
  const [shape, setShape] = useState(shapes[0])
  const [pending, setPending] = useState<{ controller: AbortController; status: string }>()
  const [error, setError] = useState('')
  const active = useRef<AbortController>(null)
  const root = useRef<HTMLDivElement>(null)
  const returning = useRef<Ask>(undefined)
  const field = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  // The picture comes into the note also when the page is left or closed.
  useEffect(() => {
    const leave = () => active.current?.abort(left)
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])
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
    if (model || asking !== 'generate') return
    active.current?.abort()
    setAsking(undefined)
  }, [model, asking])

  function cancel(focus = true) {
    active.current?.abort()
    dropImage(view, focus)
    close()
  }
  // Back to where the prompt was opened from: the text, or the empty frame.
  function leave(focus = true) {
    if (direct) return cancel(focus)
    returning.current = focus ? asking : undefined
    setError('')
    setAsking(undefined)
  }
  function start(ask: Ask) {
    setError('')
    setAsking(ask)
  }
  async function fill(status: string, make: (signal: AbortSignal) => Promise<string | undefined>) {
    if (active.current) return
    const controller = new AbortController()
    active.current = controller
    setPending({ controller, status })
    setError('')
    try {
      const { signal } = controller
      // Stopping never waits for a slow site.
      const stopped = new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      )
      const link = await Promise.race([make(signal), stopped])
      if (controller.signal.aborted) return
      if (link) fillImage(view, link)
      else dropImage(view)
      close()
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason))
      field.current?.focus()
    } finally {
      active.current = null
      setPending(undefined)
    }
  }
  // What comes after the note was left still goes into it.
  async function arrive(signal: AbortSignal, what: string, coming: Promise<string>) {
    const links = await coming
    if (links && signal.reason === left) await fillLeft(view, what, links)
    return links
  }
  function send() {
    if (!words.trim()) return
    if (asking === 'linked') void fill('Loading…', (signal) => arrive(signal, words, linkPicture(words)))
    else if (model)
      void fill('Generating…', async (signal) => {
        const place = imagePlace(view)
        return place ? paint(words, { ...place, format: `Make it a ${shape.ask}.` }, signal) : ''
      })
  }
  function use(list: FileList | null) {
    const files = Array.from(list ?? [])
    if (!files.length) return
    void fill('Attaching…', async (signal) => {
      if (!files.every((file) => picturePath.test(file.name)))
        throw new Error('Choose PNG, JPEG, GIF, WebP, SVG or AVIF images, or MP4, MOV, WebM or OGV videos.')
      return arrive(signal, files.map(({ name }) => name).join(', '), attach(files))
    })
  }
  // The button that opened the field gets the focus back.
  const refocus = (ask: Ask) => (button: HTMLButtonElement | null) => {
    if (!button || returning.current !== ask) return
    button.focus()
    returning.current = undefined
  }
  return (
    <div
      ref={root}
      className={`image-slot${asking ? ' is-asking' : ''}${pending ? ' is-busy' : ''}`}
      style={{ '--ratio': (asking === 'generate' ? shape : shapes[0]).ratio } as CSSProperties}
      onMouseDown={(event) => {
        // Buttons and empty space keep the focus, and a phone's keyboard, in the prompt.
        if (!asking || event.target === field.current) return
        event.preventDefault()
        field.current?.focus()
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        // Holding the key to clear the field stops there, before it reaches the note.
        const empty = asking && event.key === 'Backspace' && !event.repeat && !words
        if ((event.key !== 'Escape' && !empty) || forInputMethod(event)) return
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
          aria-label={fields[asking].label}
          placeholder={fields[asking].label + '…'}
          {...(asking === 'linked' && { inputMode: 'url', autoCapitalize: 'none', spellCheck: false })}
          value={words}
          readOnly={!!pending}
          send={send}
          onChange={(event) => setTyped({ ...typed, [asking]: event.target.value })}
        />
      ) : (
        <div className="image-choice" inert={!!pending}>
          <ImagePlus size={24} />
          <div className="image-actions">
            {model && (
              <button ref={refocus('generate')} onClick={() => start('generate')}>
                <Sparkles size={15} /> Generate
              </button>
            )}
            <button onClick={() => picker.current?.click()}>
              <Paperclip size={15} /> Attach
            </button>
            <button ref={refocus('linked')} onClick={() => start('linked')}>
              <Link size={15} /> Link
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
        {asking === 'generate' && !pending && (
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
            label={fields[asking].send}
            stop={pending && (() => pending.controller.abort())}
            disabled={!words.trim() || (asking === 'generate' && !model)}
            send={send}
          />
        )}
      </div>
    </div>
  )
}
