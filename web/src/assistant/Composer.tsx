import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import {
  Box,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  MessageSquarePlus,
  Minus,
  PanelRight,
  Paperclip,
  Plus,
  ScanText,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react'
import { IconPicker } from '../IconPicker'
import { attachmentFolder } from '../sync/model'
import { conversation, errorMessage, modelSettings, unavailable } from './book'
import { attachable, contextFiles, contextLimit, mentions } from './context'
import { Activity, Changes, Messages, Popup, Send, TextInput, type Surface } from './feedback'

type Props = Surface & {
  expanded: boolean
  expand: (value: boolean) => void
  close: () => void
  input: RefObject<HTMLTextAreaElement | null>
}

type Picker = {
  kind: 'commands' | 'files' | 'models' | 'effort'
  query: string
  from: number
  to: number
  mention?: boolean
}
interface Choice {
  icon: LucideIcon
  label: string
  hint?: string
  selected?: boolean
  submenu?: boolean
  choose: () => void
}

const search = {
  commands: 'Search commands',
  files: 'Search context files',
  models: 'Search models',
  effort: 'Search thinking levels',
}

function Prompt({ book, page, doc, options, input, expand }: Props) {
  const { id } = doc
  const {
    vault,
    session: { ai, assets },
    editor,
    onError,
  } = options
  const { prompt } = page.drafts
  const pending = page.pending?.threadId ? undefined : page.pending
  const [uploading, setUploading] = useState(false)
  const locked = !!pending || uploading
  const { model, reasoningEffort } = modelSettings(options, prompt)
  const current = model ?? ai.model
  const levels = ai.models[current] ?? []
  const defaultEffort = levels.includes(options.preferences.effort)
    ? options.preferences.effort
    : current === ai.model ? ai.defaultEffort : undefined
  const effort = reasoningEffort ?? defaultEffort
  const [picker, setPicker] = useState<Picker | null>(null)
  // A command temporarily borrows the prompt field, never the persisted draft.
  // Only @mentions are edits to the prompt itself.
  const searching = picker?.mention ? null : picker
  const [cursor, setCursor] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const upload = useRef<HTMLInputElement>(null)
  const ink = useRef<HTMLDivElement>(null)
  const caret = useRef<number | null>(null)
  const entries =
    prompt.text.includes('@') || picker?.kind === 'files' || picker?.kind === 'commands'
      ? vault.entries
      : null
  const index = useMemo(() => contextFiles(entries ?? [], id), [entries, id])
  const { ranges, ids } = useMemo(() => mentions(prompt.text, index), [prompt.text, index])
  const disabled =
    unavailable(options) || (ids.size > contextLimit && `Include at most ${contextLimit} files.`)
  const patch = (values: Partial<typeof prompt>) => book.prompt(id, values)
  function open(kind: Picker['kind']) {
    const area = input.current!
    const query = kind === 'commands' ? '/' : ''
    setPicker({
      kind,
      query,
      from: searching?.from ?? area.selectionStart,
      to: searching?.to ?? area.selectionEnd,
    })
    setCursor(0)
    caret.current = query.length
    area.focus({ preventScroll: true })
  }
  function finish() {
    if (searching) caret.current = searching.from
    setPicker(null)
    input.current?.focus({ preventScroll: true })
  }

  function suggestFile(area: HTMLTextAreaElement) {
    const { value, selectionStart: to, selectionEnd } = area
    const file = /(?:^|[\s([{"'“])@([^\n@]*)$/u.exec(value.slice(0, to))
    if (to !== selectionEnd || !file) return setPicker(null)
    setPicker({ kind: 'files', query: file[1], from: to - file[1].length - 1, to, mention: true })
    setCursor(0)
  }

  function change(area: HTMLTextAreaElement) {
    const { value, selectionStart: to, selectionEnd } = area
    if (searching) {
      if (!value && searching.kind === 'commands' && searching.query === '/') return finish()
      setPicker({ ...searching, query: value })
      setCursor(0)
      return
    }
    const command = /(?:^|\s)(\/[a-z]*)$/i.exec(value.slice(0, to))
    if (command && to === selectionEnd) {
      const query = command[1]
      const from = to - query.length
      const before = value.slice(0, from)
      const after = value.slice(to)
      // Typing / over highlighted text must not erase that part of the draft.
      const end = prompt.text.length - after.length
      const replaced = end >= from && prompt.text.startsWith(before) && prompt.text.endsWith(after)
      if (!replaced) patch({ text: before + after })
      setPicker({ kind: 'commands', query, from, to: replaced ? end : from })
      setCursor(0)
      return
    }
    suggestFile(area)
    patch({ text: value })
  }

  function insert(paths: string[], from: number, to: number) {
    const before = prompt.text.slice(0, from)
    const after = prompt.text.slice(to)
    const prefix = before && !/\s$/.test(before) ? ' ' : ''
    const added = prefix + paths.map((path) => `@${path}`).join(' ') + ' '
    caret.current = before.length + added.length
    patch({ text: before + added + (after.startsWith(' ') ? after.slice(1) : after) })
  }

  async function uploadFiles(files: File[]) {
    if (locked || !files.length) return
    if (files.length + ids.size > contextLimit) return onError(`Include at most ${contextLimit} files.`)
    const invalid = files.find((file) => !attachable(file.name, file.size))
    if (invalid)
      return onError(`${invalid.name}: choose a text file, PDF, PNG, JPEG, GIF or WebP up to 2 MiB.`)
    const from = searching?.from ?? input.current!.selectionStart
    const to = searching?.to ?? input.current!.selectionEnd
    finish()
    setUploading(true)
    const paths: string[] = []
    try {
      const folder = attachmentFolder(assets, doc.path)
      for (const file of files) paths.push((await vault.upload(file, folder)).path)
    } catch (error) {
      onError(errorMessage(error))
    } finally {
      setUploading(false)
      if (paths.length && book.get(id).drafts.prompt === prompt) insert(paths, from, to)
    }
  }

  function syncScroll() {
    if (ink.current && input.current) ink.current.scrollTop = input.current.scrollTop
  }
  useLayoutEffect(() => {
    if (caret.current !== null) {
      input.current?.setSelectionRange(caret.current, caret.current)
      caret.current = null
    }
    syncScroll()
  }, [prompt.text, ranges, input, searching?.query])
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0
  }, [picker?.kind, picker?.query])

  function choices(): Choice[] {
    if (!picker) return []
    const needle = (picker.mention ? picker.query : picker.query.replace(/^\/+/, '')).toLowerCase()
    if (picker.kind === 'files') {
      const files: Choice[] = []
      if (ids.size >= contextLimit || (picker.mention && ranges.some(({ from }) => from === picker.from)))
        return files
      for (const entry of index.files.values()) {
        if (ids.has(entry.id) || !entry.path.toLowerCase().includes(needle)) continue
        files.push({
          icon: entry.kind === 'note' ? FileText : Paperclip,
          label: entry.path,
          choose: () => {
            finish()
            insert([entry.path], picker.from, picker.to)
          },
        })
      }
      return files
    }
    if (picker.kind === 'models') {
      return Object.keys(ai.models)
        .filter((name) => name.toLowerCase().includes(needle))
        .map((name) => ({
          icon: Box,
          label: name,
          selected: name === current,
          choose: () => {
            patch({
              model: name === (options.preferences.model || ai.model) ? undefined : name,
              reasoningEffort: prompt.reasoningEffort && ai.models[name].includes(prompt.reasoningEffort)
                ? prompt.reasoningEffort
                : undefined,
            })
            finish()
          },
        }))
    }
    if (picker.kind === 'effort') {
      const override = prompt.reasoningEffort === reasoningEffort ? reasoningEffort : undefined
      return [undefined, ...levels]
        .filter((level) => (level ?? 'Default').toLowerCase().includes(needle))
        .map((level) => ({
          icon: Brain,
          label: level ?? 'Default',
          hint: level === undefined ? defaultEffort : undefined,
          selected: level === override,
          choose: () => {
            patch({ reasoningEffort: level })
            finish()
          },
        }))
    }
    const commands: Choice[] = []
    const selection = editor.current?.getSelection()
    if (selection)
      commands.push({
        icon: ScanText,
        label: 'Selection',
        hint: 'Use selected text',
        choose: () => {
          patch({ selection })
          finish()
        },
      })
    commands.push({
      icon: FileText,
      label: 'Page',
      hint: 'Use the whole page',
      choose: () => {
        patch({ selection: null })
        finish()
      },
    })
    if (ids.size < contextLimit) {
      if (index.files.size > ids.size)
        commands.push({
          icon: Paperclip,
          label: 'Attach',
          hint: 'Add a note or file',
          submenu: true,
          choose: () => open('files'),
        })
      commands.push({
        icon: Upload,
        label: 'Upload files',
        hint: 'Add to the vault',
        choose: () => {
          finish()
          upload.current?.click()
        },
      })
    }
    if (ai.configured && Object.keys(ai.models).length)
      commands.push({
        icon: Box,
        label: 'Model',
        hint: current,
        submenu: true,
        choose: () => open('models'),
      })
    if (ai.configured && levels.length)
      commands.push({
        icon: Brain,
        label: 'Effort',
        hint: effort ?? 'Default',
        submenu: true,
        choose: () => open('effort'),
      })
    commands.push({
      icon: MessageSquarePlus,
      label: 'New chat',
      hint: 'Start fresh',
      choose: () => {
        book.selectChat(id, undefined, prompt.text)
        expand(false)
        finish()
      },
    })
    return commands.filter((item) => item.label.toLowerCase().startsWith(needle))
  }
  const items = choices()
  const active = items[cursor] ? cursor : 0
  const visible = !!picker && (!picker.mention || items.length > 0)
  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !visible) return
    if (event.key === 'Escape') {
      event.preventDefault()
      finish()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!items.length) return
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      setCursor(next)
      list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
    } else if (!event.shiftKey && (event.key === 'Enter' || (event.key === 'Tab' && items.length))) {
      event.preventDefault()
      items[active]?.choose()
    }
  }
  function send() {
    if (visible) return items[active]?.choose()
    if (locked || page.pending || disabled || !prompt.text.trim()) return
    setPicker(null)
    expand(true)
    void book.submit(doc, prompt.selection, undefined, [...ids])
  }
  const autocomplete = {
    'aria-controls': visible ? listId : undefined,
    'aria-activedescendant': visible && items.length ? `${listId}-${active}` : undefined,
    'aria-autocomplete': 'list' as const,
  }
  return (
    <div
      className="ai-prompt"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPicker(null)
      }}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = locked ? 'none' : 'copy'
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return
        event.preventDefault()
        event.stopPropagation()
        void uploadFiles(Array.from(event.dataTransfer.files))
      }}
    >
      <input
        hidden
        multiple
        type="file"
        ref={upload}
        onChange={(event) => {
          void uploadFiles(Array.from(event.currentTarget.files!))
          event.currentTarget.value = ''
        }}
      />
      {visible && (
        <div className="ai-picker" onMouseDown={(event) => event.preventDefault()}>
          {picker.kind === 'effort' && <div className="ai-picker-label">Thinking · {current}</div>}
          <div role="listbox" aria-label="Prompt options" id={listId} ref={list}>
            {items.map(({ label, icon: Icon, hint, submenu, selected, choose }, index) => (
              <button
                key={label}
                role="option"
                aria-selected={active === index}
                tabIndex={-1}
                id={`${listId}-${index}`}
                onPointerMove={() => setCursor(index)}
                onClick={choose}
              >
                <Icon size={17} />
                <span>{label}</span>
                {hint && <small>{hint}</small>}
                {submenu && <ChevronRight className="ml-auto" size={14} />}
                {selected && <Check className="ml-auto" size={15} />}
              </button>
            ))}
            {!items.length && <div className="ai-picker-label">No matches</div>}
          </div>
        </div>
      )}
      {!pending && prompt.selection !== undefined && (
        <div className="ai-context row">
          <button
            disabled={locked}
            title={prompt.selection?.quote ?? 'Whole page'}
            onClick={() => patch({ selection: undefined })}
          >
            {prompt.selection ? <ScanText size={14} /> : <FileText size={14} />}
            {prompt.selection ? 'Selection' : 'Page'}
            <X size={12} />
          </button>
        </div>
      )}
      {uploading && (
        <div className="ai-hint" role="status">
          Adding files…
        </div>
      )}
      {disabled && prompt.text && (
        <div className="ai-hint" role="status">
          {disabled}
        </div>
      )}
      <div className="ai-controls">
        <button
          className="ai-add"
          aria-label="Prompt options"
          title="Prompt options"
          aria-expanded={visible}
          disabled={locked}
          onClick={() => (visible ? finish() : open('commands'))}
        >
          <Plus size={21} />
        </button>
        <div className="ai-prompt-field">
          {!pending && !searching && ranges.length > 0 && (
            <div className="ai-prompt-ink" ref={ink} aria-hidden="true">
              {ranges.map(({ from, to }, n) => (
                <span key={from}>
                  {prompt.text.slice(n ? ranges[n - 1].to : 0, from)}
                  <span className="ai-mention">{prompt.text.slice(from, to)}</span>
                </span>
              ))}
              {prompt.text.slice(ranges.at(-1)!.to)}
              {'\u200b'}
            </div>
          )}
          <TextInput
            {...autocomplete}
            inputRef={input}
            expandable={!options.chatHost}
            aria-label="Page prompt"
            placeholder={searching ? `${search[searching.kind]}…` : 'Work with this page'}
            readOnly={locked}
            value={pending ? '' : searching?.query ?? prompt.text}
            send={send}
            onKeyDown={keys}
            onScroll={syncScroll}
            onSelect={(event) => {
              if (picker?.mention) suggestFile(event.currentTarget)
            }}
            onChange={(event) => change(event.currentTarget)}
          />
        </div>
        {(model || prompt.model === current) && (
          <button
            className="ai-model"
            disabled={locked}
            aria-label="Change model"
            onClick={() => open('models')}
          >
            <span>{current}</span>
          </button>
        )}
        {effort && (
          <button
            className="ai-model"
            disabled={locked}
            aria-label="Change effort"
            onClick={() => open('effort')}
          >
            <span>{effort}</span>
          </button>
        )}
        <Send
          label="Send to AI"
          pending={pending}
          disabled={visible ? !items.length : locked || !!page.pending || !!disabled || !prompt.text.trim()}
          send={send}
        />
      </div>
    </div>
  )
}

function chatIcon(icon: string | File | undefined) {
  return icon instanceof File ? <ChatImage file={icon} /> : icon
}

function ChatImage({ file }: { file: File }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const url = URL.createObjectURL(file)
    ref.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [file])
  return <img className="page-icon-image" alt="" ref={ref} />
}

export function Composer(props: Props) {
  const { book, page, doc, options, expanded, expand, close, input } = props
  const { id } = doc
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [menu, setMenu] = useState(false)
  const docked = !!options.chatHost
  const open = docked || expanded
  const chat = conversation(page)
  const icon = page.conversationId && page.icons[page.conversationId]
  const change = page.conversationId && page.changes[page.conversationId]
  const pending = page.pending?.threadId ? undefined : page.pending
  const locked = !!pending
  const title =
    chat?.messages[0]?.text || pending?.user.text || doc.path.split('/').at(-1)?.replace(/\.md$/i, '')
  useLayoutEffect(() => {
    if (docked) return
    const element = root.current!
    const area = element.closest<HTMLElement>('.document-area')!
    const update = () => area.style.setProperty('--bottom-space', `${element.offsetHeight + 34}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      observer.disconnect()
      area.style.removeProperty('--bottom-space')
    }
  }, [docked])
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [open, page.conversationId, chat, pending, change, page.errors.page])

  return (
    <div
      ref={root}
      className={`ai-composer${docked ? ' is-docked' : ''}${open ? ' is-expanded' : ''}`}
      role="region"
      aria-label="Page assistant"
      onFocus={() => setFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocus(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && !menu) {
          event.preventDefault()
          close()
        }
      }}
    >
      {(focus || menu || open) && (
        <div className="ai-header">
          <IconPicker
            chat
            busy={page.loading}
            icon={typeof icon === 'string' ? icon : ''}
            image={icon instanceof File && <ChatImage file={icon} />}
            select={(value) => void book.chatIcon(id, value)}
            onOpenChange={setMenu}
          />
          <Popup
            label="Page chat history"
            align="start"
            trigger={
              <>
                <span>{title}</span>
                <ChevronDown size={13} />
              </>
            }
            finalFocus={input}
            onOpenChange={(show) => {
              setMenu(show)
              if (show) void book.refresh(id)
            }}
          >
            <Menu.Item
              disabled={locked}
              onClick={() => {
                book.selectChat(id)
                expand(false)
              }}
            >
              <MessageSquarePlus size={16} /> New chat
            </Menu.Item>
            {pending && <Menu.Item onClick={() => expand(true)}>Current chat</Menu.Item>}
            {page.conversations.map((item) => (
              <Menu.Item
                key={item.id}
                disabled={locked}
                onClick={() => {
                  if (chat !== item) book.selectChat(id, item.id)
                  expand(true)
                }}
              >
                {chatIcon(page.icons[item.id])}
                <span>{item.messages[0]?.text}</span>
                {chat === item && <Check className="ml-auto" size={15} />}
              </Menu.Item>
            ))}
            {page.historyError && (
              <div className="ai-warning" role="alert">
                {page.historyError}
              </div>
            )}
          </Popup>
          <button
            title={docked ? 'Close chat' : 'Minimize chat'}
            aria-label={docked ? 'Close chat' : 'Minimize chat'}
            onClick={close}
          >
            {docked ? <X size={17} /> : <Minus size={17} />}
          </button>
          {!docked && (
            <button
              title="Open chat in right panel"
              aria-label="Open chat in right panel"
              onClick={() => {
                expand(false)
                options.showChat()
              }}
            >
              <PanelRight size={16} />
            </button>
          )}
        </div>
      )}
      {open && (
        <div className="ai-log" ref={log}>
          {chat && <Messages items={chat.messages} doc={doc} options={options} />}
          {pending && (
            <>
              <div className="ai-message ai-user">
                <div className="ai-user-text" dir="auto">
                  {pending.user.text}
                </div>
              </div>
              <Activity />
            </>
          )}
          {change && !pending && (
            <Changes
              change={change}
              book={book}
              id={id}
              target={page.conversationId!}
              recalculate={() => {
                const selection = options.editor.current?.getSelection()
                if (change.selection && !selection)
                  return options.onError('Select the current passage first.')
                book.prompt(id, {
                  text: change.prompt,
                  selection: change.selection ? selection : undefined,
                })
                input.current?.focus({ preventScroll: true })
              }}
            />
          )}
          {page.errors.page && (
            <div className="ai-warning" role="alert">
              {page.errors.page}
            </div>
          )}
        </div>
      )}
      <Prompt {...props} />
    </div>
  )
}
