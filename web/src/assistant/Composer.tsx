import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import { insertNewline, insertNewlineAndIndent, isolateHistory } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { Menu } from '@base-ui/react/menu'
import {
  Box,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Link2,
  Maximize2,
  Minimize2,
  MessageCircle,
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
import { fileDrop } from '../fileDrop'
import { IconPicker } from '../IconPicker'
import { attachmentFolder } from '../sync/model'
import { conversation, errorMessage, modelSettings, unavailable } from './book'
import { attachments, codeAt, contextFiles, contextLimit, mentions, readable } from './context'
import { Activity, Changes, Messages, Popup, Send, Thumbnail, hasThumbnail, type Surface } from './feedback'
import { PromptEditor } from './PromptEditor'

type Props = Surface & {
  expanded: boolean
  expand: (value: boolean) => void
  close: () => void
  input: RefObject<HTMLElement | null>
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

function Prompt({
  book,
  page,
  doc,
  options,
  input,
  expand,
  close,
  root,
  focused,
  writing,
  resize,
  onMenu,
}: Props & {
  root: RefObject<HTMLDivElement | null>
  focused: boolean
  writing: boolean
  resize: (value: boolean) => void
  onMenu: (value: boolean) => void
}) {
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
  const defaultEffort = current === ai.model ? ai.defaultEffort : undefined
  const effort = reasoningEffort ?? defaultEffort
  const [picker, setPicker] = useState<Picker | null>(null)
  // A command temporarily borrows the prompt field, never the persisted draft.
  // Only @mentions are edits to the prompt itself.
  const searching = picker?.mention ? null : picker
  const [cursor, setCursor] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const upload = useRef<HTMLInputElement>(null)
  const view = useRef<EditorView>(null)
  const controls = useRef<HTMLDivElement>(null)
  const entries =
    prompt.text.includes('@') || picker?.kind === 'files' || picker?.kind === 'commands'
      ? vault.entries
      : null
  const index = useMemo(() => contextFiles(entries ?? [], id), [entries, id])
  const { ranges, ids } = useMemo(() => mentions(prompt.text, index), [prompt.text, index])
  const { entries: files, autoIds, linkIds } = attachments(ranges, prompt.linkOnly)
  const disabled =
    unavailable(options) || (ids.size > contextLimit && `Include at most ${contextLimit} files.`)
  const patch = (values: Partial<typeof prompt>) => book.prompt(id, values)
  function open(kind: Picker['kind'], query = kind === 'commands' ? '/' : '') {
    const { from, to } = searching ?? view.current!.state.selection.main
    setPicker({ kind, query, from, to })
    setCursor(0)
    view.current!.focus()
  }
  function finish() {
    setPicker(null)
    view.current!.focus()
  }

  function change(value: string, state: EditorState, changed: boolean) {
    if (searching) {
      if (!changed) return
      if (!value && searching.kind === 'commands' && searching.query === '/') return finish()
      setPicker({ ...searching, query: value })
      setCursor(0)
      return
    }
    if (!changed && !picker?.mention) return
    const { empty, to } = state.selection.main
    const file = empty && value.includes('@') && /(?:^|[\s([{"'“])@([^\n@]*)$/u.exec(value.slice(0, to))
    if (file && !codeAt(syntaxTree(state), to)) {
      setPicker({ kind: 'files', query: file[1], from: to - file[1].length - 1, to, mention: true })
      setCursor(0)
    } else setPicker(null)
    if (changed) patch({ text: value })
  }

  function insert(paths: string[], from: number, to: number) {
    // A file dropped while writing an unfinished code sample still belongs
    // to the prompt, not the example. Keep the Markdown opening line intact.
    const state = view.current?.state
    const inCode = state && codeAt(syntaxTree(state), from)
    if (inCode) from = to = 0
    const before = prompt.text.slice(0, from)
    const prefix = before && !/\s$/.test(before) ? ' ' : ''
    const added = prefix + paths.map((path) => `@${path}`).join(' ') + (inCode ? '\n' : ' ')
    if (!inCode && prompt.text[to] === ' ') to++
    if (!view.current) return patch({ text: before + added + prompt.text.slice(to) })
    view.current.dispatch({
      changes: { from, to, insert: added },
      selection: { anchor: from + added.length },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    })
    setPicker(null)
  }

  async function uploadFiles(files: File[], dropped = false) {
    if (locked || !files.length) return
    if (files.length + ids.size > contextLimit) return onError(`Include at most ${contextLimit} files.`)
    const invalid = files.find((file) => file.size > options.session.uploadLimit)
    if (invalid)
      return onError(
        `${invalid.name} exceeds the ${options.session.uploadLimit / 2 ** 20} MiB vault upload limit.`,
      )
    const { from, to } = dropped
      ? { from: prompt.text.length, to: prompt.text.length }
      : (searching ?? view.current!.state.selection.main)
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

  const drop = useEffectEvent((files: File[]) => void uploadFiles(files, true))
  // The parent composer attaches its ref after the prompt's layout effects.
  useEffect(() => fileDrop(root.current!, (files) => drop(files), locked), [root, locked])

  useLayoutEffect(() => {
    const parent = controls.current!
    const area = input.current!
    const size = () => {
      if (writing || !focused || pending || searching) {
        parent.classList.toggle('is-multiline', writing)
        return
      }
      // Always test wrapping at inline width, not the wider second row.
      parent.classList.remove('is-multiline')
      if (
        view.current!.state.doc.lines > 1 ||
        (prompt.text && area.scrollHeight > (options.chatHost ? 52 : 40))
      )
        parent.classList.add('is-multiline')
    }
    size()
    const observer = new ResizeObserver(size)
    observer.observe(parent)
    observer.observe(area)
    return () => observer.disconnect()
  }, [input, writing, focused, pending, searching, prompt.text, current, effort, options.chatHost])
  useLayoutEffect(() => {
    if (!focused) setPicker(null)
  }, [focused])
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
          hint: readable(entry) ? undefined : 'Link only',
          choose: () => {
            // Restore the draft view before making this single undoable edit.
            flushSync(finish)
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
              model: name === ai.model ? undefined : name,
              reasoningEffort:
                prompt.reasoningEffort && ai.models[name].includes(prompt.reasoningEffort)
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
    if (ids.size < contextLimit) {
      if (index.files.size > ids.size)
        commands.push({
          icon: Paperclip,
          label: 'From vault',
          hint: 'Attach an existing note or file',
          submenu: true,
          choose: () => open('files'),
        })
      commands.push({
        icon: Upload,
        label: 'From device',
        hint: 'Upload to vault and attach',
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
    return commands.filter(
      ({ label, hint }) => label.toLowerCase().includes(needle) || hint?.toLowerCase().startsWith(needle),
    )
  }
  const items = choices()
  const active = items[cursor] ? cursor : 0
  const visible = !!picker && (!picker.mention || items.length > 0)
  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.target !== input.current) return
    if (event.key === 'Enter' && (!visible || event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
      if (locked || searching) return
      const editor = view.current!
      const { state } = editor
      const { head } = state.selection.main
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        codeAt(ensureSyntaxTree(state, head) ?? syntaxTree(state), head) === 'fence'
      )
        insertNewlineAndIndent(editor)
      else if (event.shiftKey) insertNewline(editor)
      else send()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (visible) finish()
      else if (writing) resize(false)
      else close()
      return
    }
    if (!visible) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!items.length) return
      const next = (active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      setCursor(next)
      list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
    } else if (!event.shiftKey && (event.key === 'Enter' || (event.key === 'Tab' && items.length))) {
      event.preventDefault()
      items[active]?.choose()
    }
    if (event.defaultPrevented) event.stopPropagation()
  }
  function send() {
    if (visible) return items[active]?.choose()
    if (locked || page.pending || disabled || !prompt.text.trim()) return
    setPicker(null)
    resize(false)
    view.current!.focus()
    expand(true)
    void book.submit(doc, prompt.selection, undefined, { autoIds, linkIds })
  }
  return (
    <div
      className="ai-prompt"
      onKeyDownCapture={keys}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setPicker(null)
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
      {!pending && files.length > 0 && (
        <div className="ai-files" role="group" aria-label="Attached files">
          {files.map((file) => {
            const link = linkIds.includes(file.id)
            const canRead = readable(file)
            const mode = link ? 'Link only' : 'Auto'
            const preview = hasThumbnail(file)
            return (
              <button
                type="button"
                key={file.id}
                className={preview ? 'ai-thumbnail-toggle' : undefined}
                aria-label={file.path + ' · ' + mode}
                aria-pressed={link}
                title={`${file.path} · ${link ? 'Only the name, size and link go to AI' : 'AI can read this file when needed'}${canRead ? (link ? '. Click to allow reading when needed' : '. Click to send only a link') : ''}`}
                aria-disabled={!canRead || locked}
                disabled={locked}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (!canRead) return
                  patch({
                    linkOnly: link
                      ? prompt.linkOnly?.filter((id) => id !== file.id)
                      : [...(prompt.linkOnly ?? []), file.id],
                  })
                  view.current?.focus()
                }}
              >
                {preview ? (
                  <Thumbnail file={file} vault={vault} />
                ) : (
                  <>
                    {link ? <Link2 size={14} /> : <Paperclip size={14} />}
                    <span>{file.path.split('/').at(-1)}</span>
                  </>
                )}
                <small>{mode}</small>
              </button>
            )
          })}
        </div>
      )}
      {!pending && prompt.selection && (
        <button
          className="ai-context"
          disabled={locked}
          title={prompt.selection.quote}
          aria-label="Remove selection"
          onClick={() => {
            patch({ selection: undefined })
            finish()
          }}
        >
          <ScanText size={14} /> Selected text <X size={12} />
        </button>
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
      <div className="ai-controls" ref={controls}>
        <button
          className="ai-add"
          aria-label="Prompt options"
          title="Prompt options"
          aria-expanded={visible}
          disabled={locked}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => (visible ? finish() : open('commands'))}
        >
          <Plus size={21} />
        </button>
        <PromptEditor
          input={input}
          view={view}
          prompt={prompt}
          mentions={ranges}
          query={searching?.query}
          hint={searching ? `${search[searching.kind]}…` : undefined}
          pending={!!pending}
          locked={locked}
          focused={focused}
          list={visible ? listId : undefined}
          active={visible && items.length ? `${listId}-${active}` : undefined}
          command={(query) => open('commands', query)}
          change={change}
          onMenu={onMenu}
        />
        <button
          className="ai-resize-prompt"
          aria-label={writing ? 'Collapse prompt' : 'Expand prompt'}
          title={writing ? 'Collapse prompt' : 'Expand prompt'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            animateHeight(root.current!.querySelector('.ai-prompt'), () => resize(!writing))
            view.current!.focus()
            view.current!.dispatch({ scrollIntoView: true })
          }}
        >
          {writing ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        {current && (
          <div className="ai-models" onMouseDown={(event) => event.preventDefault()}>
            <button
              className="ai-model"
              disabled={locked}
              aria-label="Change model"
              title={current}
              onClick={() => open('models')}
            >
              <span>{current}</span>
            </button>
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
          </div>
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

// Measure both intrinsic sizes so even a short conversation grows smoothly.
function animateHeight(element: HTMLElement | null, update: () => void) {
  const height = element?.getBoundingClientRect().height
  flushSync(update)
  if (!element || !height || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  element.animate(
    [
      { height: height + 'px', maxHeight: height + 'px' },
      { height: element.offsetHeight + 'px', maxHeight: element.offsetHeight + 'px' },
    ],
    { duration: 230, easing: 'cubic-bezier(.2,.75,.25,1)' },
  )
}

export function Composer(props: Props) {
  const { book, page, doc, options, expanded, expand, close, input } = props
  const { id } = doc
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [menu, setMenu] = useState(false)
  const [writing, resize] = useState(false)
  const [large, setLarge] = useState(false)
  const docked = !!options.chatHost
  const focused = focus || menu
  const open = docked || (focused && expanded)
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
    const update = () => {
      area.style.setProperty('--bottom-space', `${element.offsetHeight + 34}px`)
    }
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

  function internal(target: EventTarget | null) {
    return (
      target instanceof Element &&
      (root.current?.contains(target) ||
        target.closest('.ai-menu-anchor, .chat-panel > .resize, .icon-picker[aria-label="Chat icon"]'))
    )
  }
  function minimize() {
    setFocus(false)
    setMenu(false)
    resize(false)
    setLarge(false)
  }
  useLayoutEffect(() => {
    if (!focused) return
    const outside = (event: PointerEvent) => {
      if (!internal(event.target)) minimize()
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', minimize)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', minimize)
    }
  }, [focused])
  return (
    <div
      ref={root}
      tabIndex={-1}
      className={`ai-composer${docked ? ' is-docked' : ''}${open ? ' is-expanded' : ''}${focused ? ' is-focused' : ''}${writing ? ' is-writing' : ''}${large && open && !docked ? ' is-large' : ''}`}
      role="region"
      aria-label="Page assistant"
      onFocus={() => setFocus(true)}
      onPointerDown={() => setFocus(true)}
      onBlur={(event) => {
        if (!internal(event.relatedTarget) && !menu) minimize()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && !menu) {
          event.preventDefault()
          close()
        }
      }}
    >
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
              <span>{docked && !chat && !pending ? 'Chat' : title}</span>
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
        {open && !docked && (
          <button
            title={large ? 'Shrink chat' : 'Expand chat'}
            aria-label={large ? 'Shrink chat' : 'Expand chat'}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              const atEnd =
                log.current && log.current.scrollHeight - log.current.scrollTop - log.current.clientHeight < 4
              animateHeight(log.current, () => setLarge(!large))
              if (atEnd && log.current) log.current.scrollTop = log.current.scrollHeight
            }}
          >
            {large ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        )}
        <button
          title="Minimize chat"
          aria-label="Minimize chat"
          onClick={() => {
            options.setMinimized(true)
            close()
          }}
        >
          <Minus size={17} />
        </button>
        {docked ? (
          <button title="Close chat" aria-label="Close chat" onClick={close}>
            <X size={17} />
          </button>
        ) : (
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
      {open && (
        <div className="ai-log" ref={log}>
          {docked && !chat && !pending && !page.loading && !page.errors.page && (
            <div className="ai-chat-empty">
              <MessageCircle size={24} />
              <strong>Chat about this page</strong>
              <p>
                {options.session.ai.configured
                  ? 'Ask a question or select a passage in the note.'
                  : 'Connect an AI provider to send messages.'}
              </p>
            </div>
          )}
          {chat && <Messages chat items={chat.messages} doc={doc} options={options} />}
          {pending && (
            <>
              <Messages chat items={[pending.user]} doc={doc} options={options} />
              <Activity />
            </>
          )}
          {change && !pending && (
            <Changes
              change={change}
              recalculate={() => {
                const selection = options.editor.current?.getSelection()
                if (change.selection && !selection)
                  return options.onError('Select the current passage first.')
                book.prompt(id, {
                  text: change.prompt,
                  linkOnly: change.linkOnly,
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
      <Prompt {...props} root={root} focused={focused} writing={writing} resize={resize} onMenu={setMenu} />
    </div>
  )
}
