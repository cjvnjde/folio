import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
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
import { Maximize2, Minimize2, Plus } from 'lucide-react'
import type { Entry } from '../api'
import { confirmBlank, templateEdit } from '../editor/insert/blanks'
import { fullKind } from '../editor/full/openFile'
import { useOpenFile } from '../editor/parts/fullView'
import { errorMessage } from '../lib/errors'
import type { Quoted, SourceRange } from '../markdown/passages'
import { fileDrop } from '../ui/fileDrop'
import { Send } from '../ui/Send'
import { useStableCallback } from '../ui/useStableCallback'
import { uploadEach } from '../vault/attachments'
import { attachmentFolder, noteName } from '../vault/paths'
import { promptText } from '../vault/prompts'
import { pageTitle, splitTitle } from '../vault/titles'
import { Dictating, MicButton } from '../voice/Dictating'
import { useDictation } from '../voice/dictation'
import { spaced } from '../voice/placing'
import { animateHeight } from './animateHeight'
import { AttachedFiles } from './AttachedFiles'
import {
  addPassage,
  attachments,
  codeAt,
  contextFiles,
  contextLimit,
  isThere,
  mentions,
  passageLabel,
  passageLimit,
  passageMentions,
  serverLimit,
} from './context'
import type { PromptDraft } from './drafts'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { dictates, modelInUse, unavailable } from './models'
import { asked, chatPending } from './pageState'
import {
  commandChoices,
  effortChoices,
  fileChoices,
  fileFinder,
  matching,
  modelChoices,
  passageChoice,
  promptChoices,
  serverChoices,
  type Choice,
} from './promptChoices'
import { PromptEditor } from './PromptEditor'
import { PromptPicker, searchLabels } from './PromptPicker'
import { createFirstPrompt } from './newPrompt'
import { Queue } from './Queue'
import type { Surface } from './types'
import { useHighlight } from './useHighlight'
import { usePromptPicker, type Picker } from './usePromptPicker'
import { usePrompts } from './usePrompts'

interface Props extends Surface {
  /** The composer around the prompt. Files can be dropped anywhere on it. */
  root: RefObject<HTMLDivElement | null>
  input: RefObject<HTMLElement | null>
  /** Set to what quotes a passage in the prompt. */
  insertPassage: RefObject<((range: Quoted) => void) | null>
  focused: boolean
  /** Whether the prompt takes the space of the whole chat. */
  writing: boolean
  resize: (writing: boolean) => void
  /** Whether the conversation shows above the prompt. */
  expand: (value: boolean) => void
  onMenu: (open: boolean) => void
  close: () => void
}

/** The field for the page's prompt with everything that belongs to an unsent one. */
export function Prompt({
  book,
  page,
  doc,
  options,
  root,
  input,
  insertPassage,
  focused,
  writing,
  resize,
  expand,
  onMenu,
  close,
}: Props) {
  const { id } = doc
  const { vault, recentNotes, session, editor, chatHost, onError } = options
  const { ai } = session
  const { prompt } = page.drafts
  const pending = chatPending(page)
  const question = asked(page)
  const [uploading, setUploading] = useState(false)
  const locked = uploading
  const use = modelInUse(options, prompt)
  const upload = useRef<HTMLInputElement>(null)
  const view = useRef<EditorView>(null)
  const controls = useRef<HTMLDivElement>(null)
  const picker = usePromptPicker(view, focused)
  const { shown, searching, finish } = picker
  const open = useOpenFile()
  const covering = open && vault.entries.find((entry) => entry.id === open.id)
  const subject = (covering && fullKind(covering)) ?? 'note'

  // The files of the vault matter only where the prompt can name one.
  const listed = picker.picker?.kind
  const naming = prompt.text.includes('@') || listed === 'files' || listed === 'commands'
  const index = useMemo(
    () => contextFiles(naming ? [...recentNotes, ...vault.entries] : [], id, ai.servers),
    [naming, recentNotes, vault.entries, id, ai.servers],
  )
  const { ranges, ids, servers } = useMemo(() => mentions(prompt.text, index), [prompt.text, index])
  const { entries: files } = attachments(ranges)
  const quotes = useMemo(() => passageMentions(prompt.text, prompt.passages), [prompt.text, prompt.passages])
  const serverNames = [...new Set(servers.map(({ server }) => server.name))]
  const typed = shown?.source === 'mention'
  const prompts = usePrompts(vault, shown?.kind === 'commands')
  const findFiles = useMemo(
    () => (shown?.kind === 'files' ? fileFinder([...index.files.values()], typed) : null),
    [shown?.kind, index, typed],
  )

  // Native table selections disappear when the prompt receives focus.
  const [last, remember] = useState<SourceRange | null>(null)
  useLayoutEffect(() => {
    if (options.selection || !focused) remember(options.selection)
  }, [focused, options.selection])
  const selection = options.selection ?? (focused ? last : null)
  // Only the current browser selection needs a temporary highlight while
  // chat owns focus. Attached passages stay in the prompt independently.
  useHighlight(editor, focused ? selection : null, doc.text)

  const disabled =
    unavailable(options) ||
    (new Set(quotes.map((quote) => quote.passage)).size > passageLimit &&
      `Include at most ${passageLimit} different selections.`) ||
    (ids.size > contextLimit && `Include at most ${contextLimit} files.`) ||
    (serverNames.length > serverLimit && `Include at most ${serverLimit} MCP servers.`)
  const patch = (values: Partial<PromptDraft>) => book.prompt(id, values)

  function change(value: string, state: EditorState, changed: boolean) {
    if (searching) {
      if (!changed) return
      if (!value && searching.kind === 'commands' && searching.query === '/') return finish()
      return picker.show({ ...searching, query: value })
    }
    if (!changed && picker.picker?.source !== 'mention') return
    const { empty, to } = state.selection.main
    const file = empty && value.includes('@') && /(?:^|[\s([{"'“])@([^\n@]*)$/u.exec(value.slice(0, to))
    if (file && !codeAt(syntaxTree(state), to))
      picker.show({ kind: 'files', query: file[1], from: to - file[1].length - 1, to, source: 'mention' })
    else picker.close()
    if (changed) patch({ text: value })
  }

  // Puts "@" and each name in place of a part of the prompt, as one step to undo.
  function insert(names: string[], from: number, to: number) {
    const { text } = book.get(id).drafts.prompt
    // A file dropped while writing an unfinished code sample still belongs
    // to the prompt, not the example. Keep the Markdown opening line intact.
    const state = view.current?.state
    const inCode = state && codeAt(syntaxTree(state), from)
    if (inCode) from = to = 0
    const before = text.slice(0, from)
    const prefix = before && !/\s$/.test(before) ? ' ' : ''
    const added = prefix + names.map((name) => `@${name}`).join(' ') + (inCode ? '\n' : ' ')
    if (!inCode && text[to] === ' ') to++
    if (!view.current) return patch({ text: before + added + text.slice(to) })
    view.current.dispatch({
      changes: { from, to, insert: added },
      selection: { anchor: from + added.length },
      annotations: isolateHistory.of('full'),
      scrollIntoView: true,
    })
    picker.close()
  }

  function quote(range: Quoted, replace?: { from: number; to: number }) {
    if (locked) return
    if (!isThere(doc.text, range)) return onError('Select this passage again. The note has changed.')
    const { passages, passage } = addPassage(prompt.passages, range)
    const { from, to } = replace ?? searching ?? view.current!.state.selection.main
    // Restore the draft before making a single undoable edit in it.
    if (picker.picker) flushSync(finish)
    patch({ passages })
    insert([passageLabel(passage.id).slice(1)], from, to)
    view.current?.focus()
  }
  useImperativeHandle(insertPassage, () => (range) => quote(range))

  const insertPrompt = useStableCallback((chosen: Picker, path: string, text: string) => {
    // The list was closed, or something else is typed in it by now.
    if (locked || picker.picker !== chosen) return
    // Restore the draft before making a single undoable edit in it.
    flushSync(finish)
    const field = view.current!
    const title = pageTitle(splitTitle(noteName(doc.path)).title)
    field.dispatch(templateEdit(field.state, promptText(text, path, doc.path), { title }, chosen))
  })
  // The text goes into the message, so that the owner sees what is sent, can change
  // it, and finds it in the chat after the note has changed.
  async function addPrompt(chosen: Picker, { id: prompt, path }: Entry) {
    try {
      insertPrompt(chosen, path, (await vault.read(prompt)).text)
    } catch (error) {
      onError(errorMessage(error))
    }
  }
  async function startPrompts() {
    finish()
    try {
      options.onCreated(await createFirstPrompt(vault))
    } catch (error) {
      onError(errorMessage(error))
    }
  }

  const { dictation } = book
  const speech = useDictation(dictation, id, (words, sends) => {
    if (picker.picker) flushSync(finish)
    const field = view.current!
    const { from, to } = field.state.selection.main
    const { text } = book.get(id).drafts.prompt
    const insert = spaced(text.slice(0, from), words, text.slice(to))
    flushSync(() =>
      field.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.trimEnd().length },
        annotations: isolateHistory.of('full'),
        scrollIntoView: true,
      }),
    )
    if (sends) sendNow()
    else back()
  })
  const back = () => focusWithoutKeyboard(input.current)

  async function uploadFiles(files: File[], dropped = false) {
    if (locked || !files.length) return
    if (files.length + ids.size > contextLimit) return onError(`Include at most ${contextLimit} files.`)
    const { uploadLimit } = session
    const invalid = files.find((file) => file.size > uploadLimit)
    if (invalid)
      return onError(`${invalid.name} exceeds the ${uploadLimit / 2 ** 20} MiB vault upload limit.`)
    const { from, to } = dropped
      ? { from: prompt.text.length, to: prompt.text.length }
      : (searching ?? view.current!.state.selection.main)
    finish()
    setUploading(true)
    let paths: string[] = []
    try {
      const folder = attachmentFolder(session.assets, doc.path)
      const attached = await uploadEach(files, (file) => vault.upload(file, folder), onError)
      paths = attached.map(({ path }) => path)
    } catch (error) {
      onError(errorMessage(error))
    } finally {
      setUploading(false)
      const { text } = book.get(id).drafts.prompt
      // A message can have come back into the field meanwhile. The files follow it then.
      const [start, end] = text === prompt.text ? [from, to] : [text.length, text.length]
      if (paths.length) insert(paths, start, end)
    }
  }
  const drop = useEffectEvent((files: File[]) => void uploadFiles(files, true))
  // The parent composer attaches its ref after the prompt's layout effects.
  useEffect(
    () => fileDrop(root.current!, { receive: (files) => drop(files), disabled: locked }),
    [root, locked],
  )

  function removeFile(file: Entry) {
    if (picker.picker) flushSync(finish)
    const field = view.current!
    field.dispatch({
      changes: ranges
        .filter((range) => range.entry.id === file.id)
        .map(({ from, to }) => ({ from, to: prompt.text[to] === ' ' ? to + 1 : to })),
      annotations: isolateHistory.of('full'),
    })
    field.focus()
  }

  const speaking = !!speech
  useLayoutEffect(() => {
    const parent = controls.current!
    const area = input.current!
    const size = () => {
      if (writing || searching || speaking) {
        parent.classList.toggle('is-multiline', writing)
        return
      }
      // Always test wrapping at inline width, not the wider second row.
      parent.classList.remove('is-multiline')
      if (view.current!.state.doc.lines > 1 || (prompt.text && area.scrollHeight > 40))
        parent.classList.add('is-multiline')
    }
    size()
    const observer = new ResizeObserver(size)
    observer.observe(parent)
    observer.observe(area)
    return () => observer.disconnect()
  }, [input, writing, searching, speaking, prompt.text])

  function choices(): Choice[] {
    if (!shown) return []
    const query = typed ? shown.query : shown.query.replace(/^\/+/, '')
    const set = (values: Partial<PromptDraft>) => {
      patch(values)
      finish()
    }
    const passage = selection && passageChoice(selection, () => quote(selection, shown))
    const room = ids.size < contextLimit
    switch (shown.kind) {
      case 'models':
        return matching(modelChoices(ai, use, prompt, set), query)
      case 'effort':
        return matching(effortChoices(use, set), query)
      case 'files': {
        // The "@" already names something.
        if (typed && [...ranges, ...quotes, ...servers].some(({ from }) => from === shown.from)) return []
        const found = (room && findFiles?.(query, ids)) || []
        const offered = fileChoices(found, (file) => {
          // Restore the draft before making a single undoable edit in it.
          flushSync(finish)
          insert([file.path], shown.from, shown.to)
        })
        if (!typed) return offered
        const named = serverChoices(index.servers.values(), query, ({ name }) => {
          insert([name], shown.from, shown.to)
        })
        const quoted = passage && 'selection'.startsWith(query.toLowerCase()) ? [passage] : []
        return [...quoted, ...named, ...offered]
      }
      case 'commands': {
        const commands = commandChoices(
          { ai, use, room, files: index.files.size > ids.size },
          {
            open: picker.open,
            upload() {
              finish()
              upload.current?.click()
            },
            newChat() {
              finish()
              if (options.own) return options.own.create()
              book.selectChat(id)
              expand(false)
            },
          },
        )
        return [
          ...matching(passage ? [passage, ...commands] : commands, query, true),
          ...promptChoices(prompts, query, {
            insert: (prompt) => void addPrompt(shown, prompt),
            create: () => void startPrompts(),
          }),
        ]
      }
    }
  }
  const items = choices()
  const marked = items[picker.active(items.length)]
  const visible = !!picker.picker && (picker.picker.source !== 'mention' || items.length > 0)

  const canSend = !locked && !disabled && (speech ? speech.phase === 'recording' : !!prompt.text.trim())
  function send() {
    if (visible) return marked?.choose()
    if (!canSend) return
    if (speech) return dictation.stop(id, true)
    picker.close()
    resize(false)
    back()
    expand(true)
    void book.send(id)
  }
  const sendNow = useStableCallback(send)
  function enter({ shiftKey, metaKey, ctrlKey }: KeyboardEvent) {
    if (locked || searching) return
    const field = view.current!
    const { state } = field
    const { head } = state.selection.main
    // In a code block Enter goes on with the code, unless a modifier asks to send.
    if (!metaKey && !ctrlKey && codeAt(ensureSyntaxTree(state, head) ?? syntaxTree(state), head) === 'fence')
      insertNewlineAndIndent(field)
    else if (shiftKey) insertNewline(field)
    else if (metaKey || ctrlKey || !confirmBlank(field)) send()
  }
  function keys(event: KeyboardEvent) {
    const filter = event.target instanceof HTMLInputElement && event.target.type === 'search'
    if (event.nativeEvent.isComposing || event.keyCode === 229 || (!filter && event.target !== input.current))
      return
    if (filter && event.key === 'Enter' && event.shiftKey) return
    const handled = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (event.key === 'Enter' && (!visible || event.shiftKey)) {
      handled()
      enter(event)
    } else if (event.key === 'Escape') {
      handled()
      if (visible) finish()
      else if (writing) resize(false)
      else close()
    } else if (!visible) return
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      handled()
      picker.move(event.key === 'ArrowDown' ? 1 : -1, items.length)
    } else if (!event.shiftKey && (event.key === 'Enter' || (event.key === 'Tab' && items.length))) {
      handled()
      marked?.choose()
    }
  }

  return (
    <div
      className="ai-prompt"
      onKeyDownCapture={keys}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) picker.close()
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
      {(focused || chatHost || page.paused) && <Queue {...{ book, page, doc, options, input }} />}
      <PromptPicker state={picker} choices={items} model={use.model} />
      {files.length > 0 && <AttachedFiles files={files} vault={vault} locked={locked} remove={removeFile} />}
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
      <div className="ai-controls" ref={controls} data-speaking={speech && (prompt.text ? 'below' : 'alone')}>
        <button
          className="ai-add"
          aria-label="Prompt options"
          title="Prompt options"
          aria-expanded={visible}
          disabled={locked}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => (visible ? finish() : picker.open('commands'))}
        >
          <Plus size={21} />
        </button>
        <PromptEditor
          id={id}
          states={book.promptStates}
          input={input}
          view={view}
          text={prompt.text}
          mentions={ranges}
          passages={quotes}
          servers={servers}
          query={searching?.query}
          hint={searching ? `${searchLabels[searching.kind]}…` : undefined}
          empty={
            question
              ? 'Or answer in your own words'
              : pending
                ? 'Next message'
                : options.own
                  ? 'Ask anything'
                  : `Work with this ${subject}`
          }
          locked={locked}
          focused={focused}
          list={visible ? picker.listId : undefined}
          active={visible && marked ? `${picker.listId}-${picker.active(items.length)}` : undefined}
          command={(query) => picker.open('commands', query)}
          change={change}
          onMenu={onMenu}
        />
        <button
          className="ai-resize-prompt"
          aria-label={writing ? 'Collapse prompt' : 'Expand prompt'}
          title={writing ? 'Collapse prompt' : 'Expand prompt'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            animateHeight(event.currentTarget.closest<HTMLElement>('.ai-prompt'), () => resize(!writing))
            view.current!.focus()
            view.current!.dispatch({ scrollIntoView: true })
          }}
        >
          {writing ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        {speech ? (
          <Dictating
            {...{ dictation, speech }}
            field={id}
            cancel={() => {
              animateHeight(controls.current, () => dictation.cancel(id))
              back()
            }}
          />
        ) : (
          dictates(options) && (
            <MicButton
              disabled={locked}
              start={() =>
                animateHeight(
                  controls.current,
                  () => void dictation.start(id, (words) => book.said(id, words)),
                )
              }
            />
          )
        )}
        <Send
          label={question ? 'Answer' : page.pending ? 'Send after this answer' : 'Send to AI'}
          stop={pending && !speech && !prompt.text.trim() ? () => pending.controller.abort() : undefined}
          disabled={visible ? !marked : !canSend}
          send={send}
        />
      </div>
    </div>
  )
}
