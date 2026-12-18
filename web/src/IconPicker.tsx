import { lazy, Suspense, useRef, useState, type ReactNode } from 'react'
import { Popover } from '@base-ui/react/popover'
import { ImagePlus, SmilePlus } from 'lucide-react'
import './pageIcons.css'

const EmojiPicker = lazy(() => import('./EmojiPicker'))

export function IconPicker({
  icon,
  image,
  busy,
  select,
  onOpenChange,
  chat = false,
}: {
  icon: string
  image?: ReactNode
  busy?: boolean
  select: (value: string | File) => void
  onOpenChange?: (open: boolean) => void
  chat?: boolean
}) {
  const [open, setOpen] = useState(false)
  const upload = useRef<HTMLInputElement>(null)
  const label = `${image || icon ? 'Change' : 'Add'} ${chat ? 'chat icon' : 'icon'}`
  function toggle(value: boolean) {
    setOpen(value)
    onOpenChange?.(value)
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
        className={chat ? 'chat-icon' : image || icon ? 'page-icon' : 'add-icon'}
        disabled={busy}
      >
        {image || icon || (
          <>
            <SmilePlus size={15} />
            {!chat && 'Add icon'}
          </>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="z-50" align="start" sideOffset={5}>
          <Popover.Popup
            className="icon-picker rounded-2xl p-2"
            aria-label={chat ? 'Chat icon' : 'Page icon'}
            initialFocus={false}
          >
            <Suspense fallback={<p className="muted">Loading emoji…</p>}>
              <EmojiPicker icon={icon} select={choose} />
            </Suspense>
            <div className="icon-actions">
              <button onClick={() => upload.current?.click()}>
                <ImagePlus size={16} /> Upload image
              </button>
              {(icon || image) && <button onClick={() => choose('')}>Remove icon</button>}
            </div>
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
