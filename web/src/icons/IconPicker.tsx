import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { ImagePlus, SmilePlus, Trash2 } from 'lucide-react'
import { BackCloses } from '../ui/BackCloses'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { requestImage, type Entry } from '../api'
import { errorMessage } from '../lib/errors'
import { lazyPart } from '../lib/lazyPart'
import type { Box } from '../ui/crop'
import { keyboardClosed } from '../ui/typing'
import type { Vault } from '../sync/types'
import { ownIconFolder } from '../vault/paths'
import { IconEditor } from './IconEditor'
import { iconName, ownIcons, type OwnIcon } from './ownIcons'
import { cutOut, iconFile, IconImage, iconPrompt, openPicture } from './pageIcons'
import './pageIcons.css'

const EmojiPicker = lazyPart(async () => (await import('./EmojiPicker')).EmojiPicker)

// What AI can do for an icon: suggest emoji with the chat model and paint one with the
// image model.
export interface IconAI {
  suggest: boolean
  imageModel?: string
}

/** An icon that the image model paints, or why it could not. */
export type Painting = { description: string; error?: string }

// The same parts as in EmojiPicker, so that the popup has its size from the start.
const LoadingEmoji = () => (
  <>
    <input disabled aria-label="Search icons" placeholder="Search icons…" />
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
  vault,
  uploadLimit,
  onError,
  ai,
}: {
  icon: string
  image?: Entry
  busy?: boolean
  /** Takes an emoji, a picture of the owner, or nothing. */
  select: (value: string | Entry) => void
  vault: Pick<Vault, 'entries' | 'upload' | 'trash' | 'assetURL' | 'online'>
  uploadLimit: number
  onError: (message: string) => void
  ai?: IconAI
}) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<{ picture: HTMLImageElement; name: string; own?: OwnIcon }>()
  const [painting, setPainting] = useState<Painting>()
  const upload = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  // Back from the editor, the caret is in the search again.
  useEffect(() => {
    const icons = list.current
    if (!editing || !icons) return
    return () => {
      if (icons.closest('[data-open]') && !keyboardClosed()) icons.querySelector('input')?.focus()
    }
  }, [editing])
  const { entries } = vault
  const own = useMemo(() => (open ? ownIcons(entries) : []), [open, entries])
  const label = `${image || icon ? 'Change' : 'Add'} icon`

  function choose(value: string | Entry) {
    setOpen(false)
    select(value)
  }
  const failed = (error: unknown) => onError(errorMessage(error))
  const add = (file: File) => vault.upload(file, ownIconFolder)

  async function take(file: File) {
    try {
      const picture = await openPicture(file, uploadLimit)
      const name = iconName(file.name.replace(/\.[^.]+$/, ''))
      const { naturalWidth: width, naturalHeight: height } = picture
      // Of a picture that isn't about square, the owner chooses the part.
      if (Math.abs(width - height) > Math.max(width, height) / 20) setEditing({ picture, name })
      else choose(await add(await iconFile(picture, name)))
    } catch (error) {
      failed(error)
    }
  }

  async function edit(own: OwnIcon) {
    try {
      const response = await fetch(await vault.assetURL(own.entry.id))
      if (!response.ok) throw new Error('Could not open this icon.')
      const file = new File([await response.blob()], own.name, { type: 'image/png' })
      setEditing({ picture: await openPicture(file, Infinity), name: own.name, own })
    } catch (error) {
      failed(error)
    }
  }

  // The picture before the edit stays, so that the owner can go back to it.
  async function accept(canvas?: HTMLCanvasElement, part?: Box) {
    const { name, own } = editing!
    try {
      choose(canvas ? await add(await iconFile(canvas, name, part)) : own!.entry)
    } catch (error) {
      failed(error)
    }
  }

  async function remove({ kept }: OwnIcon) {
    setEditing(undefined)
    try {
      for (const { id } of kept) await vault.trash(id)
    } catch (error) {
      failed(error)
    }
  }

  // It goes on when the popup closes, and the icon is there the next time.
  async function paint(description: string) {
    setPainting({ description })
    try {
      const picture = await requestImage({ prompt: iconPrompt(description), model: ai!.imageModel! })
      const icon = new File([await cutOut(picture)], 'icon.png', { type: 'image/png' })
      await add(await iconFile(await openPicture(icon, Infinity), iconName(description)))
      setPainting(undefined)
    } catch (error) {
      setPainting({ description, error: errorMessage(error) })
    }
  }

  return (
    <Popover.Root
      open={open}
      onOpenChange={(value, details) => {
        // Escape leaves the edit first.
        if (!value && editing && details.reason === 'escape-key') {
          details.cancel()
          setEditing(undefined)
        } else setOpen(value)
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setEditing(undefined)
      }}
    >
      <Popover.Trigger
        aria-label={label}
        title={label}
        className={image || icon ? 'page-icon' : 'add-icon'}
        disabled={busy}
      >
        {image ? (
          <IconImage key={image.id} asset={image} vault={vault} />
        ) : (
          icon || (
            <>
              <SmilePlus size={15} /> Add icon
            </>
          )
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="z-50" align="start" sideOffset={5}>
          <Popover.Popup className="icon-picker" aria-label="Note icon" initialFocus={false}>
            <div className="icon-list" ref={list} inert={!!editing}>
              <ErrorBoundary>
                <Suspense fallback={<LoadingEmoji />}>
                  <EmojiPicker
                    icon={icon}
                    image={image}
                    own={own}
                    vault={vault}
                    select={choose}
                    edit={(own) => void edit(own)}
                    suggest={ai?.suggest}
                    paint={ai?.imageModel ? paint : undefined}
                    painting={painting}
                  />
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
            </div>
            {editing && (
              <IconEditor
                picture={editing.picture}
                accept={(canvas, part) => void accept(canvas, part)}
                back={() => setEditing(undefined)}
                remove={editing.own && (() => void remove(editing.own!))}
                notes={editing.own?.notes}
              />
            )}
            <input
              hidden
              ref={upload}
              type="file"
              accept="image/*"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void take(file)
              }}
            />
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
