import { Suspense, useEffect, useRef, useState, type ReactNode } from 'react'
import { Popover } from '@base-ui/react/popover'
import {
  ArrowLeft,
  ImagePlus,
  LoaderCircle,
  RotateCcw,
  SmilePlus,
  Sparkles,
  Trash2,
  WandSparkles,
} from 'lucide-react'
import { BackCloses } from '../ui/BackCloses'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { requestImage } from '../api'
import { cutOut, iconPrompt } from './pageIcons'
import './pageIcons.css'
import { errorMessage } from '../lib/errors'
import { lazyPart } from '../lib/lazyPart'

const EmojiPicker = lazyPart(async () => (await import('./EmojiPicker')).EmojiPicker)

// What AI can do for this icon: suggest emoji with the chat model and paint
// an icon with the image model.
export interface IconAI {
  suggest: boolean
  imageModel?: string
  // The page title, as a starting description.
  subject?: string
}

// The same parts as in EmojiPicker, so that the popup has its size from the start.
const LoadingEmoji = () => (
  <>
    <input disabled aria-label="Search emoji" placeholder="Search emoji…" />
    <div className="emoji-groups" />
    <div className="emoji-list">
      <p className="muted" role="status">
        Loading emoji…
      </p>
    </div>
  </>
)

export function IconPicker({
  icon,
  image,
  busy,
  select,
  ai,
}: {
  icon: string
  image?: ReactNode
  busy?: boolean
  select: (value: string | File) => void
  ai?: IconAI
}) {
  const [open, setOpen] = useState(false)
  const [painting, setPainting] = useState(false)
  const upload = useRef<HTMLInputElement>(null)
  const label = `${image || icon ? 'Change' : 'Add'} icon`
  function toggle(value: boolean) {
    setOpen(value)
    if (!value) setPainting(false)
  }
  function choose(value: string | File) {
    toggle(false)
    select(value)
  }
  return (
    <Popover.Root open={open} onOpenChange={toggle}>
      <Popover.Trigger
        aria-label={label}
        title={label}
        className={image || icon ? 'page-icon' : 'add-icon'}
        disabled={busy}
      >
        {image || icon || (
          <>
            <SmilePlus size={15} /> Add icon
          </>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="z-50" align="start" sideOffset={5}>
          <Popover.Popup className="icon-picker" aria-label="Note icon" initialFocus={false}>
            {painting && ai?.imageModel ? (
              <Painter
                model={ai.imageModel}
                subject={ai.subject ?? ''}
                use={choose}
                back={() => setPainting(false)}
              />
            ) : (
              <>
                <ErrorBoundary>
                  <Suspense fallback={<LoadingEmoji />}>
                    <EmojiPicker icon={icon} select={choose} suggest={ai?.suggest} />
                  </Suspense>
                </ErrorBoundary>
                <div className="icon-footer" role="group" aria-label="Icon actions">
                  <button
                    title="Upload image"
                    aria-label="Upload image"
                    onClick={() => upload.current?.click()}
                  >
                    <ImagePlus size={17} />
                  </button>
                  {ai?.imageModel && (
                    <button
                      title="Generate icon"
                      aria-label="Generate icon"
                      onClick={() => setPainting(true)}
                    >
                      <WandSparkles size={17} />
                    </button>
                  )}
                  {(icon || image) && (
                    <button
                      className="danger"
                      title="Remove icon"
                      aria-label="Remove icon"
                      onClick={() => choose('')}
                    >
                      <Trash2 size={17} />
                    </button>
                  )}
                </div>
              </>
            )}
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
      <input
        hidden
        ref={upload}
        type="file"
        accept="image/*"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) choose(file)
        }}
      />
    </Popover.Root>
  )
}

// Describe an icon, let the image model paint it and keep the result only
// when the user picks it. The plain background becomes transparent.
function Painter({
  model,
  subject,
  use,
  back,
}: {
  model: string
  subject: string
  use: (file: File) => void
  back: () => void
}) {
  const [description, setDescription] = useState(subject)
  const [result, setResult] = useState<{ file: File; url: string }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController>(null)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (result) return () => URL.revokeObjectURL(result.url)
  }, [result])

  async function paint() {
    if (!description.trim() || active.current) return
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError('')
    try {
      const picture = await requestImage({ prompt: iconPrompt(description), model }, controller.signal)
      const png = await cutOut(picture)
      controller.signal.throwIfAborted()
      const file = new File([png], 'icon.png', { type: 'image/png' })
      setResult({ file, url: URL.createObjectURL(file) })
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason))
    } finally {
      if (active.current === controller) active.current = null
      setBusy(false)
    }
  }

  return (
    <div className="icon-painter">
      <div className="icon-painter-head">
        <button aria-label="Back to emoji" title="Back to emoji" onClick={back}>
          <ArrowLeft size={16} />
        </button>
        <strong>Generate icon</strong>
      </div>
      <textarea
        autoFocus
        aria-label="Describe the icon"
        placeholder="Describe the icon, for example “a paper plane with a sparkle”"
        rows={2}
        maxLength={400}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void paint()
          }
        }}
      />
      <div className="icon-preview" aria-live="polite">
        {busy ? (
          <span className="muted">
            <LoaderCircle size={18} className="animate-spin" /> Painting…
          </span>
        ) : result ? (
          <img src={result.url} alt={`Generated icon: ${description}`} />
        ) : error ? (
          <span className="error" role="alert">
            {error}
          </span>
        ) : (
          <span className="muted">The image model paints one icon. Nothing changes until you use it.</span>
        )}
      </div>
      <div className="icon-actions">
        {result ? (
          <>
            <button disabled={busy} onClick={() => void paint()}>
              <RotateCcw size={16} /> Try again
            </button>
            <button className="primary" disabled={busy} onClick={() => use(result.file)}>
              Use icon
            </button>
          </>
        ) : (
          <button className="primary" disabled={busy || !description.trim()} onClick={() => void paint()}>
            <Sparkles size={16} /> Generate
          </button>
        )}
      </div>
    </div>
  )
}
