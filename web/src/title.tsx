import { useEffect, useRef, useState, type Ref } from 'react'
import { Popover } from '@base-ui/react/popover'
import { SmilePlus } from 'lucide-react'
import type { Entry, Vault } from './types'

// Keep the icon in the portable filename, not in the note's Markdown.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function splitTitle(name: string) {
  if (/^[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(name)) {
    const icon = graphemes.segment(name).containing(0)!.segment
    if (name[icon.length] === ' ' && name.length > icon.length + 1)
      return { icon, title: name.slice(icon.length + 1) }
  }
  return { icon: '', title: name }
}

const icons = [
  '📝',
  '📚',
  '📌',
  '🗂️',
  '🗓️',
  '💡',
  '🎯',
  '✅',
  '⭐',
  '❤️',
  '🔥',
  '⚡',
  '🌱',
  '🌿',
  '🌸',
  '🌻',
  '☀️',
  '🌙',
  '🌈',
  '🌍',
  '🌊',
  '🏔️',
  '🏠',
  '🚀',
  '💻',
  '🎮',
  '🎨',
  '🎵',
  '📷',
  '🎬',
  '💬',
  '☕',
  '🧠',
  '🧪',
  '🛠️',
  '🔍',
  '🔐',
  '📊',
  '💼',
  '🧭',
]

export default function PageTitle({
  entry,
  fresh,
  move,
  inputRef,
  focusEditor,
  onError,
}: {
  entry: Entry
  fresh: boolean
  move: Vault['move']
  inputRef: Ref<HTMLInputElement>
  focusEditor: () => void
  onError: (message: string) => void
}) {
  const folder = entry.path.slice(0, entry.path.lastIndexOf('/') + 1)
  const { title, icon } = splitTitle(entry.path.slice(folder.length, -3))
  const [draft, setDraft] = useState<string | null>(fresh ? '' : null)
  const [open, setOpen] = useState(false)
  const saving = useRef('')
  const cancel = useRef(false)

  async function save(value: string, nextIcon: string, finish: boolean) {
    const name = value.trim().replace(/\.md$/i, '').trim() || title
    const path = folder + (nextIcon ? `${nextIcon} ` : '') + name + '.md'
    if (path === entry.path || path === saving.current) {
      if (finish && !saving.current) setDraft(null)
      return
    }
    if (name.includes('/')) {
      if (finish) onError('A page title cannot contain a slash.')
      return
    }
    saving.current = path
    try {
      await move(entry.id, path)
      if (saving.current === path && finish) setDraft((v) => (v === value ? null : v))
    } catch (error) {
      if (finish) onError((error as Error).message)
    } finally {
      if (saving.current === path) saving.current = ''
    }
  }
  useEffect(() => {
    if (!draft?.trim() || draft === title) return
    const timer = setTimeout(() => void save(draft, icon, false), 750)
    return () => clearTimeout(timer)
  }, [draft, title, folder, icon])

  return (
    <div className="page-heading">
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          aria-label={icon ? 'Change icon' : 'Add icon'}
          className={icon ? 'page-icon' : 'add-icon'}
        >
          {icon || (
            <>
              <SmilePlus size={15} /> Add icon
            </>
          )}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner className="z-50" align="start" sideOffset={5}>
            <Popover.Popup className="icon-picker rounded-2xl p-2" aria-label="Page icon">
              <div className="grid grid-cols-8">
                {icons.map((item) => (
                  <button
                    key={item}
                    aria-pressed={item === icon}
                    onClick={() => {
                      setOpen(false)
                      void save(draft ?? title, item, true)
                    }}
                  >
                    {item}
                  </button>
                ))}
              </div>
              {icon && (
                <button
                  className="w-full muted"
                  onClick={() => {
                    setOpen(false)
                    void save(draft ?? title, '', true)
                  }}
                >
                  Remove icon
                </button>
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      <input
        ref={inputRef}
        aria-label="Page title"
        autoFocus={fresh}
        placeholder="New page"
        value={draft ?? title}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (cancel.current) cancel.current = false
          else if (draft !== null) void save(draft, icon, true)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            cancel.current = true
            setDraft(null)
          } else if (e.key !== 'Enter' && !(e.key === 's' && (e.ctrlKey || e.metaKey))) return
          e.preventDefault()
          focusEditor()
        }}
      />
    </div>
  )
}
