import { useEffect, useMemo, useRef, useState, type Ref } from 'react'
import { ListPlus } from 'lucide-react'
import { IconPicker, type IconAI } from './IconPicker'
import { IconImage, iconFile, iconFolder, iconPath } from './pageIcons'
import type { Entry } from './api'
import type { Vault } from './sync/types'

// Keep the icon in the portable filename, not in the note's Markdown.
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export function splitTitle(name: string) {
  if (/^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}]|[0-9#*]\uFE0F?\u20E3)/u.test(name)) {
    const icon = graphemes.segment(name).containing(0)!.segment
    if (name[icon.length] === ' ' && name.length > icon.length + 1)
      return { icon, title: name.slice(icon.length + 1) }
  }
  return { icon: '', title: name }
}

// The name of a new page isn't a title yet.
export const pageTitle = (name: string) => (/^Untitled(?: \(\d+\))?$/.test(name.trim()) ? '' : name.trim())

export default function PageTitle({
  entry,
  fresh,
  vault,
  uploadLimit,
  inputRef,
  focusEditor,
  onTitled,
  addProperties,
  onError,
  ai,
}: {
  entry: Entry
  fresh: boolean
  vault: Vault
  uploadLimit: number
  inputRef: Ref<HTMLInputElement>
  focusEditor: (newLine?: boolean) => void
  // An untitled page got its title.
  onTitled: (title: string) => void
  addProperties: () => void
  onError: (message: string) => void
  // AI suggestions and generated icons, when available.
  ai?: Omit<IconAI, 'subject'>
}) {
  const folder = entry.path.slice(0, entry.path.lastIndexOf('/') + 1)
  const { title, icon } = splitTitle(entry.path.slice(folder.length, -3))
  const [draft, setDraft] = useState<string | null>(fresh ? '' : null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ value: string; message: string }>()
  const invalid = failure && failure.value === draft
  const path = iconPath(entry.id)
  const image = useMemo(
    () => vault.entries.find((item) => !item.deleted && item.kind === 'asset' && item.path === path),
    [vault.entries, path],
  )
  const saving = useRef('')
  const cancel = useRef(false)
  const untitled = useRef(!pageTitle(title))

  async function save(value: string, nextIcon: string, finish: boolean) {
    const name = value.trim().replace(/\.md$/i, '').trim() || title
    const path = folder + (nextIcon ? `${nextIcon} ` : '') + name + entry.path.slice(-3)
    function reject(message: string) {
      if (value === draft && nextIcon === icon) setFailure({ value, message })
      else if (finish) onError(message)
      return false
    }
    if (path === entry.path || path === saving.current) {
      if (finish && !saving.current) setDraft(null)
      return path === entry.path
    }
    if (name.includes('/')) return reject('A page title cannot contain a slash.')
    saving.current = path
    try {
      await vault.move(entry.id, path)
      if (saving.current === path && finish) setDraft((v) => (v === value ? null : v))
      return true
    } catch (error) {
      return reject((error as Error).message)
    } finally {
      if (saving.current === path) saving.current = ''
    }
  }
  useEffect(() => {
    if (busy || !draft?.trim() || draft === title) return
    const timer = setTimeout(() => void save(draft, icon, false), 750)
    return () => clearTimeout(timer)
  }, [draft, title, folder, icon, busy])

  async function changeIcon(next: string | File) {
    setBusy(true)
    try {
      if (typeof next === 'string') {
        if (await save(draft ?? title, next, true)) {
          if (image) await vault.trash(image.id)
        }
        return
      }

      // Upload first: a failed decode or upload must leave the old icon intact.
      // Identical uploads reuse the asset; replacements get a temporary suffix.
      const file = await iconFile(next, entry.id, uploadLimit)
      const replacement = await vault.upload(file, iconFolder)
      if (icon && !(await save(draft ?? title, '', true))) {
        if (replacement.id !== image?.id) await vault.trash(replacement.id)
        return
      }
      if (image && image.id !== replacement.id) await vault.trash(image.id)
      if (replacement.path !== path) await vault.move(replacement.id, path)
    } catch (error) {
      onError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="page-heading">
      <div className="page-heading-actions">
        {!icon && !image && (
          <IconPicker icon="" busy={busy} select={changeIcon} ai={ai && { ...ai, subject: title }} />
        )}
        <button type="button" className="add-icon add-properties" onClick={addProperties}>
          <ListPlus size={15} /> Add properties
        </button>
      </div>
      {(icon || image) && (
        <IconPicker
          icon={icon}
          image={image && <IconImage key={image.id} asset={image} vault={vault} />}
          busy={busy}
          select={changeIcon}
          ai={ai && { ...ai, subject: title }}
        />
      )}
      <input
        ref={inputRef}
        readOnly={busy}
        aria-label="Page title"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? 'title-error' : undefined}
        autoFocus={fresh}
        placeholder="New page"
        value={draft ?? title}
        onChange={(e) => {
          setFailure(undefined)
          setDraft(e.target.value)
        }}
        onBlur={() => {
          if (cancel.current) cancel.current = false
          else if (draft !== null) {
            const name = pageTitle(draft)
            if (untitled.current && name) {
              untitled.current = false
              onTitled(name)
            }
            void save(draft, icon, true)
          }
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            cancel.current = true
            setDraft(null)
          } else if (e.key !== 'Enter' && !(e.key === 's' && (e.ctrlKey || e.metaKey))) return
          e.preventDefault()
          // Enter at the end of the title starts a new first line, like a
          // line break would; elsewhere it just moves into the page.
          const input = e.currentTarget
          focusEditor(
            e.key === 'Enter' &&
              input.selectionStart === input.value.length &&
              input.selectionEnd === input.value.length,
          )
        }}
      />
      {invalid && (
        <p id="title-error" role="alert">
          Title not saved. {failure.message}
        </p>
      )}
    </div>
  )
}
