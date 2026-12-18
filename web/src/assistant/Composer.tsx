import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { Menu } from '@base-ui/react/menu'
import {
  Box,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileText,
  MessageSquarePlus,
  Minus,
  PanelRight,
  Paperclip,
  Plus,
  ScanText,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { Entry } from '../types'
import { conversation, modelSettings, unavailable } from './book'
import { Activity, Changes, Messages, Popup, Send, TextInput, type Surface } from './feedback'

function contextFiles(entries: Entry[], id: string, included: string[], query: string) {
  const needle = query.toLowerCase()
  return entries.filter(
    (entry) =>
      entry.id !== id &&
      !entry.deleted &&
      !included.includes(entry.id) &&
      (entry.kind === 'note' ||
        (entry.kind === 'asset' &&
          entry.size <= 2 << 20 &&
          /\.(?:txt|csv|tsv|json|yaml|yml|xml|html|md|log|png|jpe?g|gif|webp)$/i.test(entry.path))) &&
      entry.path.toLowerCase().includes(needle),
  )
}

type Props = Surface & {
  expanded: boolean
  expand: (value: boolean) => void
  close: () => void
  input: RefObject<HTMLTextAreaElement | null>
}

type Picker = {
  kind: 'commands' | 'files' | 'models' | 'thinking'
  query: string
  from?: number
  to?: number
}
interface Choice {
  icon: LucideIcon
  label: string
  hint?: string
  selected?: boolean
  submenu?: boolean
  choose: () => void
}

function Prompt({ book, page, doc, options, input, expand }: Props) {
  const { id } = doc
  const { vault, session: { ai }, editor } = options
  const { prompt } = page.drafts
  const pending = page.pending?.threadId ? undefined : page.pending
  const locked = !!pending || !!page.clearing
  const { model, reasoningEffort } = modelSettings(options, prompt)
  const current = model ?? ai.model
  const levels = ai.models[current] ?? []
  const included = prompt.contextIds.map((key) => vault.entries.find((e) => e.id === key && !e.deleted))
  const disabled = unavailable(options) || (included.some((e) => !e) && 'Remove unavailable files before sending.')
  const [picker, setPicker] = useState<Picker | null>(null)
  const [cursor, setCursor] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const listId = useId()
  const caret = useRef<number | null>(null)
  const patch = (values: Partial<typeof prompt>) => book.prompt(id, values)
  const focus = () => input.current?.focus({ preventScroll: true })
  const open = (kind: Picker['kind']) => {
    setCursor(0)
    setPicker({ kind, query: '' })
    if (kind !== 'files') focus()
  }

  function suggest(area: HTMLTextAreaElement) {
    if (locked) return
    const { value, selectionStart: to, selectionEnd } = area
    const match = to === selectionEnd && /(?:\/([a-z]*)|(?:^|\s)@([^\s@]*))$/i.exec(value.slice(0, to))
    if (!match || (match[2] !== undefined && included.length >= 6)) {
      setPicker(null)
      return
    }
    const query = match[1] ?? match[2]
    setPicker({ kind: match[1] === undefined ? 'files' : 'commands', query, from: to - query.length - 1, to })
    setCursor(0)
  }

  function removeToken(replacement = '') {
    setPicker(null)
    focus()
    if (picker?.from === undefined) return prompt.text
    const before = prompt.text.slice(0, picker.from) + replacement
    const after = prompt.text.slice(picker.to)
    caret.current = before.length
    return before + (before.endsWith(' ') && after.startsWith(' ') ? after.slice(1) : after)
  }

  useLayoutEffect(() => {
    if (caret.current === null) return
    input.current?.setSelectionRange(caret.current, caret.current)
    caret.current = null
  }, [prompt.text, input])

  function submenu(kind: Picker['kind']) {
    const text = removeToken()
    if (text !== prompt.text) patch({ text })
    open(kind)
  }

  function choices(): Choice[] {
    if (!picker) return []
    if (picker.kind === 'files') {
      return contextFiles(vault.entries, id, prompt.contextIds, picker.query).map((entry) => ({
        icon: entry.kind === 'note' ? FileText : Paperclip,
        label: entry.path,
        choose: () => patch({
          text: removeToken(`@${entry.path} `),
          contextIds: [...prompt.contextIds, entry.id],
        }),
      }))
    }
    const thinking = {
      icon: Brain,
      label: 'Thinking',
      hint: reasoningEffort ?? 'Default',
      submenu: true,
      choose: () => submenu('thinking'),
    }
    if (picker.kind === 'models') {
      const models: Choice[] = Object.keys(ai.models).map((name) => ({
        icon: Box,
        label: name,
        selected: name === current,
        choose: () => {
          patch({
            model: name === ai.model ? undefined : name,
            reasoningEffort: name === current ? reasoningEffort : undefined,
          })
          if (ai.models[name].length) open('thinking')
          else removeToken()
        },
      }))
      if (levels.length) models.push(thinking)
      return models
    }
    if (picker.kind === 'thinking') {
      return [undefined, ...levels].map((level) => ({
        icon: Brain,
        label: level ?? 'Default',
        selected: level === reasoningEffort,
        choose: () => {
          patch({ reasoningEffort: level })
          removeToken()
        },
      }))
    }
    const commands: Choice[] = [
      {
        icon: ScanText,
        label: 'Selection',
        hint: 'Use selected text',
        choose: () => {
          const selection = editor.current?.getSelection()
          if (!selection) return options.onError('Select text in the page first.')
          patch({ text: removeToken(), selection })
        },
      },
      {
        icon: FileText,
        label: 'Page',
        hint: 'Use the whole page',
        choose: () => patch({ text: removeToken(), selection: null }),
      },
    ]
    if (included.length < 6)
      commands.push({
        icon: Paperclip,
        label: 'Attach',
        hint: 'Add a note or file',
        submenu: true,
        choose: () => submenu('files'),
      })
    if (current)
      commands.push({
        icon: Box,
        label: 'Model',
        hint: current,
        submenu: true,
        choose: () => submenu('models'),
      })
    if (levels.length) commands.push(thinking)
    commands.push({
      icon: MessageSquarePlus,
      label: 'New chat',
      hint: 'Start fresh',
      choose: () => {
        book.selectChat(id, undefined, removeToken())
        expand(false)
      },
    })
    return commands.filter((item) => item.label.toLowerCase().startsWith(picker.query.toLowerCase()))
  }
  const items = choices()
  const active = items[cursor] ? cursor : 0
  const visible = !!picker && (picker.kind !== 'commands' || items.length > 0)
  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !visible) return
    if (event.key === 'Escape') {
      event.preventDefault()
      setPicker(null)
      focus()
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
    if (locked || page.pending || disabled || !prompt.text.trim()) return
    if (picker?.kind === 'commands' && picker.from !== undefined && items.length)
      return items[active].choose()
    setPicker(null)
    expand(true)
    void book.submit(doc, prompt.selection)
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
    >
      {visible && (
        <div className="ai-picker" onMouseDown={(event) => {
          if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
        }}>
          {picker.kind === 'files' && picker.from === undefined && (
            <input
              {...autocomplete}
              autoFocus
              aria-label="Search context files"
              placeholder="Find a note or attachment…"
              value={picker.query}
              onKeyDown={keys}
              onChange={(event) => {
                setCursor(0)
                setPicker({ ...picker, query: event.target.value })
              }}
            />
          )}
          {picker.kind === 'thinking' && <div className="ai-picker-label">Thinking · {current}</div>}
          <div role="listbox" aria-label="Prompt options" id={listId} ref={list}>
            {items.map(({ label, icon: Icon, hint, submenu, selected, choose }, index) => (
              <button
                key={label}
                role="option"
                aria-selected={active === index}
                tabIndex={-1}
                id={`${listId}-${index}`}
                onPointerEnter={() => setCursor(index)}
                onClick={choose}
              >
                <Icon size={17} />
                <span>{label}</span>
                {hint && <small>{hint}</small>}
                {submenu && <ChevronRight className="ml-auto" size={14} />}
                {selected && <Check className="ml-auto" size={15} />}
              </button>
            ))}
            {!items.length && <div className="ai-picker-label">No matching notes or attachments</div>}
          </div>
        </div>
      )}
      {!pending && (prompt.selection !== undefined || !!included.length) && (
        <div className="ai-context row">
          {prompt.selection !== undefined && (
            <button title={prompt.selection?.quote ?? 'Whole page'} onClick={() => patch({ selection: undefined })}>
              {prompt.selection ? <ScanText size={14} /> : <FileText size={14} />}
              {prompt.selection ? 'Selection' : 'Page'}
              <X size={12} />
            </button>
          )}
          {included.map((file, index) => (
            <button
              key={prompt.contextIds[index]}
              title={`Remove ${file?.path ?? 'missing file'}`}
              onClick={() => patch({ contextIds: prompt.contextIds.filter((_, n) => n !== index) })}
            >
              <span>{file?.path ?? 'Unavailable'}</span>
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      {disabled && prompt.text && <div className="ai-hint" role="status">{disabled}</div>}
      <div className="ai-controls">
        <button
          className="ai-add"
          aria-label="Prompt options"
          title="Prompt options"
          aria-expanded={visible}
          disabled={locked}
          onClick={() => visible ? setPicker(null) : open('commands')}
        >
          <Plus size={21} />
        </button>
        <TextInput
          {...autocomplete}
          inputRef={input}
          expandable={!options.chatHost}
          aria-label="Page prompt"
          placeholder="Work with this page"
          readOnly={locked}
          value={pending ? '' : prompt.text}
          send={send}
          onKeyDown={keys}
          onSelect={(event) => {
            if (!picker || picker.from !== undefined) suggest(event.currentTarget)
          }}
          onChange={(event) => {
            suggest(event.currentTarget)
            patch({ text: event.target.value })
          }}
        />
        {(model || reasoningEffort) && (
          <button
            className="ai-model"
            disabled={locked}
            aria-label="Change model and thinking"
            onClick={() => open('models')}
          >
            <span>{[model, reasoningEffort].filter(Boolean).join(' ')}</span>
          </button>
        )}
        <Send
          label="Send to AI"
          pending={pending}
          disabled={locked || !!page.pending || !!disabled || !prompt.text.trim()}
          send={send}
        />
      </div>
    </div>
  )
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
  const change = page.conversationId && page.changes[page.conversationId]
  const pending = page.pending?.threadId ? undefined : page.pending
  const locked = !!pending || !!page.clearing
  const title = chat?.messages[0]?.text || pending?.user.text || doc.path.split('/').at(-1)?.replace(/\.md$/i, '')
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
          <Popup
            label="Page chat history"
            align="start"
            trigger={<><span>{title}</span><ChevronDown size={13} /></>}
            finalFocus={input}
            onOpenChange={(show) => {
              setMenu(show)
              if (show) void book.refresh(id)
            }}
          >
            <Menu.Item disabled={locked} onClick={() => {
              book.selectChat(id)
              expand(false)
            }}>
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
                <span>{item.messages[0]?.text}</span>
                {chat === item && <Check className="ml-auto" size={15} />}
              </Menu.Item>
            ))}
            {page.historyError && <div className="ai-warning" role="alert">{page.historyError}</div>}
          </Popup>
          <Popup label="Chat actions" trigger={<Ellipsis size={17} />} finalFocus={input} onOpenChange={setMenu}>
            <Menu.Item
              className="ai-danger"
              disabled={!!page.pending || locked || !options.vault.online || !page.conversations.length}
              onClick={() => {
                if (window.confirm('Clear all chats for this page? Comments will be kept.')) void book.clear(id)
              }}
            >
              <Trash2 size={15} /> Clear page chat history
            </Menu.Item>
          </Popup>
          <button
            title={docked ? 'Close chat' : 'Minimize chat'}
            aria-label={docked ? 'Close chat' : 'Minimize chat'}
            onClick={close}
          >
            {docked ? <X size={17} /> : <Minus size={17} />}
          </button>
          {!docked && (
            <button title="Open chat in right panel" aria-label="Open chat in right panel" onClick={() => {
              expand(false)
              options.showChat()
            }}>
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
              <div className="ai-message ai-user"><div className="ai-user-text" dir="auto">{pending.user.text}</div></div>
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
                if (change.selection && !selection) return options.onError('Select the current passage first.')
                book.prompt(id, {
                  text: change.prompt,
                  selection: change.selection ? selection : undefined,
                  contextIds: change.contextIds,
                })
                input.current?.focus({ preventScroll: true })
              }}
            />
          )}
          {page.errors.page && <div className="ai-warning" role="alert">{page.errors.page}</div>}
        </div>
      )}
      <Prompt {...props} />
    </div>
  )
}
