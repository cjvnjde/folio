import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import { insertNewlineAndIndent, isolateHistory } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { ChatInfo, Entry, ServerInfo } from '../../api'
import { linkToChat } from '../../chats/links'
import { confirmBlank, templateEdit } from '../../editor/insert/blanks'
import { pastedFiles } from '../../editor/typing/clipboard'
import { continueBlock } from '../../editor/typing/writingKeys'
import { errorMessage } from '../../lib/errors'
import { startedName } from '../../markdown/mentions'
import { fileDrop } from '../../ui/fileDrop'
import { forInputMethod } from '../../ui/inputMethod'
import { useStableCallback } from '../../ui/useStableCallback'
import { hiddenNow } from '../../sync/hidden'
import { uploadEach } from '../../vault/attachments'
import { folderFor, noteName } from '../../vault/paths'
import { promptText } from '../../vault/prompts'
import { pageTitle, splitTitle } from '../../vault/titles'
import { useDictation } from '../../voice/dictation'
import { spaced } from '../../voice/placing'
import { chatMentions } from '../message/chatLabel'
import { codeAt } from '../message/codeAt'
import { attachments, contextFiles, contextLimit, mentions, nameFor, serverLimit } from '../message/context'
import { sourcePath } from '../state/ownChat'
import {
  chatChoices,
  fileChoices,
  fileFinder,
  promptChoices,
  serverChoices,
  type Choice,
} from './promptChoices'
import type { Surface } from '../state/types'
import { usePromptPicker, type Picker } from './usePromptPicker'
import { usePrompts } from './usePrompts'

interface Props extends Pick<Surface, 'book' | 'doc' | 'options'> {
  /** The name of the field, for its cursor, its undo history and what is said into it. */
  name: string
  text: string
  /** The text as it is by now, which can be newer than what shows. */
  read: () => string
  /** Keeps what is typed. */
  write: (text: string) => void
  /** Files can be dropped anywhere on it. */
  root: RefObject<HTMLElement | null>
  input: RefObject<HTMLElement | null>
  focused: boolean
  /** Nothing can be written now. */
  readOnly?: boolean
  /** The MCP servers that it can name. */
  servers?: ServerInfo[]
  /** How a file or folder is named after the "@". By its path, unless something else is said. */
  nameOf?: (file: Entry) => string
  /** The assistant reads it, and takes only so many files and servers. */
  limited?: boolean
  /** Why these files can't go along with the message. */
  refuse: (files: File[], named: Set<string>) => string | false
  /** What the open list offers. */
  choices: (field: MessageField, list: Picker) => Choice[]
  /** Whether what is written can be sent. */
  ready: boolean
  send: () => void
  /** Goes back to the field after something else had the focus. */
  back: () => void
  /** For keys that the field has no use for. Tells whether it had one. */
  otherKey?: (event: KeyboardEvent) => boolean
}

/** What can be done with the text of a field from outside, for the lists. */
export interface MessageField {
  picker: ReturnType<typeof usePromptPicker>
  /** The files that the text names. */
  ids: Set<string>
  /** Another file fits, and the vault has one. */
  room: boolean
  more: boolean
  /** Asks for files of the device. */
  browse: () => void
  /** Whether the "@" at this place names something already. */
  named: (from: number) => boolean
  /** What is behind an "@", and the files also in the list of files. */
  files: (query: string) => Choice[]
  servers: (query: string) => Choice[]
  chats: (chats: ChatInfo[], query: string) => Choice[]
  /** The saved prompts. */
  prompts: (query: string) => Choice[]
}

/**
 * The field for a message to the assistant or a comment: the text with what it names after an "@",
 * the lists for "@" and "/", files from the device, dictation and the keys. MessageControls shows it.
 */
export function useMessageField({
  name,
  text,
  read,
  write,
  book,
  doc,
  options,
  root,
  input,
  focused,
  readOnly = false,
  servers: known,
  nameOf = nameFor,
  limited = true,
  refuse,
  choices,
  ready,
  send: sends,
  back,
  otherKey,
}: Props) {
  const { id, path } = doc
  const folderPath = sourcePath(doc)
  const { vault, recentNotes, session, revealMarkup, onError } = options
  const [uploading, setUploading] = useState(false)
  const locked = uploading || readOnly
  const upload = useRef<HTMLInputElement>(null)
  const view = useRef<EditorView>(null)
  const controls = useRef<HTMLDivElement>(null)
  const picker = usePromptPicker(view, focused)
  const { shown, searching, finish } = picker

  const onLink = useStableCallback(options.onLink)
  const around = useMemo(
    () => ({ doc: { id, path: folderPath }, entries: vault.entries, revealMarkup, onLink }),
    [id, folderPath, vault.entries, revealMarkup, onLink],
  )

  // The files of the vault matter only where the text can name one.
  const listed = shown?.kind
  const naming = text.includes('@') || listed === 'files' || listed === 'commands'
  const index = useMemo(
    () => contextFiles(naming ? [...recentNotes, ...vault.entries] : [], id, known),
    [naming, recentNotes, vault.entries, id, known],
  )
  const { ranges: all, servers } = useMemo(() => mentions(text, index), [text, index])
  // Who types "@Plans/" can go on with something in that folder, so it is no label yet.
  const { from, to, source } = picker.picker ?? {}
  const entered =
    source === 'mention'
      ? all.find((one) => one.entry.kind === 'folder' && one.from === from && one.to === to)
      : undefined
  const ranges = useMemo(() => (entered ? all.filter((one) => one !== entered) : all), [all, entered])
  const ids = useMemo(() => new Set(ranges.map(({ entry }) => entry.id)), [ranges])
  const chats = useMemo(() => chatMentions(text), [text])
  const { entries: files } = useMemo(() => attachments(ranges), [ranges])
  const typed = shown?.source === 'mention'
  const prompts = usePrompts(vault, shown?.kind === 'commands')
  const hides = useMemo(
    () => hiddenNow(shown?.kind === 'files' ? vault.entries : []),
    [shown?.kind, vault.entries],
  )
  const findFiles = useMemo(
    () => (shown?.kind === 'files' ? fileFinder([...index.files.values()], typed, hides) : null),
    [shown?.kind, index, typed, hides],
  )
  const room = ids.size < contextLimit
  const tooMany =
    limited &&
    ((ids.size > contextLimit && `Include at most ${contextLimit} files and folders.`) ||
      (new Set(servers.map(({ server }) => server.name)).size > serverLimit &&
        `Include at most ${serverLimit} MCP servers.`))

  function change(value: string, state: EditorState, changed: boolean) {
    if (searching) {
      if (!changed) return
      if (!value && searching.kind === 'commands' && searching.query === '/') return finish()
      return picker.show({ ...searching, query: value })
    }
    if (!changed && picker.picker?.source !== 'mention') return
    const { empty, to } = state.selection.main
    const query = empty ? startedName(value.slice(0, to)) : undefined
    if (query !== undefined && !codeAt(syntaxTree(state), to))
      picker.show({ kind: 'files', query, from: to - query.length - 1, to, source: 'mention' })
    else picker.close()
    if (changed) write(value)
  }

  // Puts "@" and each name in place of a stretch of the text, as one step to undo.
  function insert(names: string[], from: number, to: number) {
    const text = read()
    // A file dropped while writing an unfinished code sample still belongs
    // to the message, not the example. Keep the Markdown opening line intact.
    const state = view.current?.state
    const inCode = state && codeAt(syntaxTree(state), from)
    if (inCode) from = to = 0
    const before = text.slice(0, from)
    const prefix = before && !/\s$/.test(before) ? ' ' : ''
    const added = prefix + names.map((name) => `@${name}`).join(' ') + (inCode ? '\n' : ' ')
    if (!inCode && text[to] === ' ') to++
    if (!view.current) return write(before + added + text.slice(to))
    view.current.dispatch({
      changes: { from, to, insert: added },
      selection: { anchor: from + added.length },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    })
    picker.close()
  }

  const insertPrompt = useStableCallback((chosen: Picker, from: string, prompt: string) => {
    // The list was closed, or something else is typed in it by now.
    if (locked || picker.picker !== chosen) return
    // Restore the draft before making a single undoable edit in it.
    flushSync(finish)
    const field = view.current!
    const title = pageTitle(splitTitle(noteName(path)).title)
    field.dispatch(templateEdit(field.state, promptText(prompt, from, folderPath), { title }, chosen))
  })
  // The text goes into the message, so that the owner sees what is sent, can change
  // it, and finds it there after the note has changed.
  async function addPrompt(chosen: Picker, { id: prompt, path: from }: Entry) {
    try {
      insertPrompt(chosen, from, (await vault.read(prompt)).text)
    } catch (error) {
      onError(errorMessage(error))
    }
  }

  const { dictation } = book
  const speech = useDictation(dictation, name, (words, last) => {
    if (picker.picker) flushSync(finish)
    const field = view.current!
    const { from, to } = field.state.selection.main
    const text = read()
    const insert = spaced(text.slice(0, from), words, text.slice(to))
    flushSync(() =>
      field.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.trimEnd().length },
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      }),
    )
    if (last) sendNow()
    else back()
  })

  async function uploadFiles(files: File[], dropped = false) {
    if (locked || !files.length) return
    const refused = refuse(files, ids)
    if (refused) return onError(refused)
    const { uploadLimit } = session
    const invalid = files.find((file) => file.size > uploadLimit)
    if (invalid)
      return onError(`${invalid.name} exceeds the ${uploadLimit / 2 ** 20} MiB vault upload limit.`)
    const { from, to } = dropped
      ? { from: text.length, to: text.length }
      : (searching ?? view.current!.state.selection.main)
    finish()
    setUploading(true)
    const attached: Entry[] = []
    try {
      await uploadEach(
        files,
        async (file) => {
          const entry = await vault.upload(file, folderFor(file.name, session.assets, folderPath))
          attached.push(entry)
          return entry
        },
        onError,
      )
    } catch (error) {
      onError(errorMessage(error))
    } finally {
      setUploading(false)
      const now = read()
      // A message can have come back into the field meanwhile. The files follow it then.
      const [start, end] = now === text ? [from, to] : [now.length, now.length]
      if (attached.length) insert(attached.map(nameOf), start, end)
    }
  }
  const drop = useEffectEvent((files: File[]) => void uploadFiles(files, true))
  // What is around the field attaches its ref after the layout effects of the field.
  useEffect(
    () => fileDrop(root.current!, { receive: (files) => drop(files), disabled: locked }),
    [root, locked],
  )

  // Before the editor gets it, which takes only text.
  function paste(event: ClipboardEvent) {
    const files = pastedFiles(event.clipboardData)
    if (!files.length) return
    event.preventDefault()
    event.stopPropagation()
    void uploadFiles(files)
  }

  /** Takes names out of the text, as one step to undo. */
  function removeNames(names: { from: number; to: number }[]) {
    if (picker.picker) flushSync(finish)
    const field = view.current!
    field.dispatch({
      changes: names.map(({ from, to }) => ({ from, to: text[to] === ' ' ? to + 1 : to })),
      annotations: isolateHistory.of('full'),
    })
    field.focus()
  }
  const removeFile = (file: Entry) => removeNames(ranges.filter(({ entry }) => entry.id === file.id))

  const field: MessageField = {
    picker,
    ids,
    room,
    more: index.files.size > ids.size,
    browse() {
      finish()
      upload.current?.click()
    },
    named: (from) => [...ranges, ...servers, ...chats].some((one) => one.from === from),
    files: (query) =>
      fileChoices(
        [
          ...(entered ? [entered.entry] : []),
          ...((room && findFiles?.(query, entered ? new Set([...ids, entered.entry.id]) : ids)) || []),
        ],
        (file) => {
          // Restore the draft before making a single undoable edit in it.
          flushSync(finish)
          insert([nameOf(file)], shown!.from, shown!.to)
        },
        hides,
      ),
    servers: (query) =>
      serverChoices(index.servers.values(), query, ({ name }) => insert([name], shown!.from, shown!.to)),
    chats: (list, query) =>
      chatChoices(list, query, vault.entries, (chat) => insert([linkToChat(chat)], shown!.from, shown!.to)),
    prompts: (query) => promptChoices(prompts, query, (prompt) => void addPrompt(shown!, prompt)),
  }
  const items = shown ? choices(field, shown) : []
  const marked = items[picker.active(items.length)]
  const visible = !!picker.picker && (picker.picker.source !== 'mention' || items.length > 0)

  const canSend = ready && !tooMany && !locked && (speech ? speech.phase === 'recording' : !!text.trim())
  function send() {
    if (visible) return marked?.choose()
    if (!canSend) return
    if (speech) return dictation.stop(name, true)
    picker.close()
    sends()
  }
  const sendNow = useStableCallback(send)
  function enter({ shiftKey, metaKey, ctrlKey }: KeyboardEvent) {
    if (locked || searching) return
    const field = view.current!
    const { state } = field
    const { head } = state.selection.main
    const now = metaKey || ctrlKey
    const inCode = codeAt(ensureSyntaxTree(state, head) ?? syntaxTree(state), head) === 'fence'
    // In a code block Enter goes on with the code. Shift Enter does in a note what Enter does.
    if (!now && (shiftKey || inCode)) {
      if (!continueBlock(field)) insertNewlineAndIndent(field)
    } else if (now || !confirmBlank(field)) send()
  }
  function keys(event: KeyboardEvent) {
    const filter = event.target instanceof HTMLInputElement && event.target.type === 'search'
    if (forInputMethod(event) || (!filter && event.target !== input.current)) return
    if (filter && event.key === 'Enter' && event.shiftKey) return
    const handled = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (event.key === 'Enter' && (!visible || event.shiftKey)) {
      handled()
      enter(event)
    } else if (event.key === 'Escape' && visible) {
      handled()
      finish()
    } else if (!filter && !searching && otherKey?.(event)) handled()
    else if (!visible) return
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      handled()
      picker.move(event.key === 'ArrowDown' ? 1 : -1, items.length)
    } else if (!event.shiftKey && (event.key === 'Enter' || (event.key === 'Tab' && items.length))) {
      handled()
      marked?.choose()
    }
  }

  return {
    ...field,
    name,
    text,
    view,
    input,
    controls,
    upload,
    around,
    ranges,
    /** The files that the text names, each once. */
    attached: files,
    mentioned: servers,
    /** The other chats that the text points at. */
    pointed: chats,
    tooMany,
    uploading,
    locked,
    focused,
    items,
    marked,
    visible,
    canSend,
    speech,
    dictation,
    states: book.promptStates,
    change,
    insert,
    uploadFiles,
    paste,
    removeNames,
    removeFile,
    removeChat: (address: string) => removeNames(chats.filter((chat) => chat.address === address)),
    send,
    back,
    keys,
  }
}

export type Field = ReturnType<typeof useMessageField>
