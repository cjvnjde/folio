import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { Clock, ListPlus } from 'lucide-react'
import { IconPicker, type IconAI } from '../icons/IconPicker'
import { IconImage, iconFile, iconPicture, placeIcon } from '../icons/pageIcons'
import { dirname, iconFolder, join } from '../vault/paths'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { shortcutLetter } from '../ui/shortcuts'
import { takeFocus } from '../ui/takeFocus'
import { label, pageTitle, splitTitle } from '../vault/titles'
import { nameProblems } from '../vault/validation'
import { errorMessage } from '../lib/errors'

const cleaned = (value: string) => value.trim().replace(/\.md$/i, '').trim()

export default function PageTitle({
  entry,
  fresh,
  vault,
  uploadLimit,
  inputRef,
  focusEditor,
  onTitled,
  addProperties,
  schedule,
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
  // Makes a scheduled task of a prompt that isn't one yet.
  schedule?: () => void
  onError: (message: string) => void
  // AI suggestions and generated icons, when available.
  ai?: Omit<IconAI, 'subject'>
}) {
  const folder = dirname(entry.path)
  const { title, icon } = splitTitle(label(entry))
  const [draft, setDraft] = useState<string | null>(fresh ? '' : null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ value: string; message: string }>()
  const invalid = failure && failure.value === draft
  const image = useMemo(() => iconPicture(vault.entries, entry), [vault.entries, entry])
  const heading = useRef<HTMLDivElement>(null)
  const saving = useRef('')
  // The name that was asked for last, and the title before the current one.
  const asked = useRef('')
  const before = useRef(title)
  // Escape goes back to the title from before the typing, also when a pause has saved another one.
  const start = useRef(title)
  const cancel = useRef(false)
  const left = useRef(false)
  const untitled = useRef(!pageTitle(title))

  async function save(value: string, nextIcon: string, finish: boolean) {
    const name = cleaned(value) || title
    const path = join(folder, (nextIcon ? `${nextIcon} ` : '') + name + entry.path.slice(-3))
    function reject(message: string) {
      if (!left.current && value === draft && nextIcon === icon) setFailure({ value, message })
      else if (finish) onError(message)
      return false
    }
    if (path === (saving.current || entry.path)) {
      if (finish && !saving.current) setDraft(null)
      return path === entry.path
    }
    if (name.includes('/')) return reject(nameProblems.slash)
    saving.current = path
    asked.current = name
    try {
      await vault.move(entry.id, path)
      if (saving.current === path && finish) setDraft((v) => (v === value ? null : v))
      return true
    } catch (error) {
      return reject(errorMessage(error))
    } finally {
      if (saving.current === path) saving.current = ''
    }
  }
  // The field keeps what was typed while it has the focus. After a rename somewhere else
  // that is the old name, and saving it would undo the rename.
  useLayoutEffect(() => {
    const old = before.current
    before.current = title
    if (title === old || title === asked.current) return
    start.current = title
    setDraft((draft) => (draft !== null && cleaned(draft) === old ? null : draft))
  }, [title])
  const saveDraft = useEffectEvent((finish: boolean) => {
    if (draft !== null) void save(draft, icon, finish)
  })
  useEffect(() => {
    if (busy || !draft?.trim() || draft === title) return
    const timer = setTimeout(() => saveDraft(false), 750)
    return () => clearTimeout(timer)
  }, [draft, title, folder, icon, busy])
  // Another page can take the place of this one while its title has the focus.
  // The browser reports no blur for a field that is removed.
  useEffect(
    () => () => {
      left.current = true
      saveDraft(true)
    },
    [],
  )

  async function changeIcon(next: string | File) {
    setBusy(true)
    try {
      if (typeof next === 'string') {
        if (await save(draft ?? title, next, true)) await placeIcon(vault, entry.id)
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
      await placeIcon(vault, entry.id, replacement)
    } catch (error) {
      onError(errorMessage(error))
    } finally {
      flushSync(() => setBusy(false))
      // The button for the icon was off meanwhile, or another one is there now.
      const button = (name: string) => heading.current?.querySelector<HTMLElement>(name)
      if (document.activeElement === document.body) takeFocus(button('.page-icon') ?? button('.add-icon'))
    }
  }

  return (
    <div className="page-heading" ref={heading}>
      <div className="page-heading-actions">
        {!icon && !image && (
          <IconPicker icon="" busy={busy} select={changeIcon} ai={ai && { ...ai, subject: title }} />
        )}
        <button type="button" className="add-icon add-properties" onClick={addProperties}>
          <ListPlus size={15} /> Add properties
        </button>
        {schedule && (
          <button type="button" className="add-icon" onClick={schedule}>
            <Clock size={15} /> Schedule
          </button>
        )}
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
        aria-label="Note title"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? 'title-error' : undefined}
        autoFocus={fresh}
        placeholder="New note"
        value={draft ?? title}
        onChange={(e) => {
          setFailure(undefined)
          setDraft(e.target.value)
        }}
        onFocus={() => (start.current = title)}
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
            setDraft(start.current)
            void save(start.current, icon, true)
          } else if (e.key !== 'Enter' && !(shortcutLetter(e) === 's' && (e.ctrlKey || e.metaKey))) return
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
