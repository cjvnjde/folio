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
import { insertNewlineAndIndent, isolateHistory } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { Maximize2, Minimize2, Plus } from 'lucide-react'
import type { Entry, Passage } from '../api'
import { confirmBlank, templateEdit } from '../editor/insert/blanks'
import { fullKind } from '../editor/full/openFile'
import { useOpenFile } from '../editor/parts/fullView'
import { continueBlock } from '../editor/typing/writingKeys'
import { errorMessage } from '../lib/errors'
import { isThere, partKey, type Quoted, type SourceRange } from '../markdown/passages'
import { fileDrop } from '../ui/fileDrop'
import { forInputMethod } from '../ui/inputMethod'
import { Send } from '../ui/Send'
import { useStableCallback } from '../ui/useStableCallback'
import { uploadEach } from '../vault/attachments'
import { imagePath } from '../vault/fileTypes'
import { attachmentFolder, noteName } from '../vault/paths'
import { promptText } from '../vault/prompts'
import { pageTitle, splitTitle } from '../vault/titles'
import { Dictating, MicButton } from '../voice/Dictating'
import { useDictation } from '../voice/dictation'
import { spaced } from '../voice/placing'
import { animateHeight } from './animateHeight'
import { Attached } from './Attached'
import { codeAt } from './codeAt'
import { attachments, contextFiles, contextLimit, mentions, serverLimit, startedName } from './context'
import { isBlank, type PromptDraft } from './drafts'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { dictates, modelInUse, unavailable } from './models'
import { asked, chatPending } from './pageState'
import { partLabel, partLimit, partMentions } from './parts'
import { selectedPart } from './partWords'
import {
  commandChoices,
  effortChoices,
  fileChoices,
  fileFinder,
  matching,
  modelChoices,
  partChoices,
  promptChoices,
  selectionChoice,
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
  /** Set to what adds a part to the prompt. */
  insertPart: RefObject<((part: Quoted) => void) | null>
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
  insertPart,
  focused,
  writing,
  resize,
  expand,
  onMenu,
  close,
}: Props) {
  const { id } = doc
  const { vault, recentNotes, session, editor, chatHost, revealMarkup, onError } = options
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

  const onLink = useStableCallback(options.onLink)
  const around = useMemo(
    () => ({ doc: { id, path: doc.path }, entries: vault.entries, revealMarkup, onLink }),
    [id, doc.path, vault.entries, revealMarkup, onLink],
  )

  // The files of the vault matter only where the prompt can name one.
  const listed = picker.picker?.kind
  const naming = prompt.text.includes('@') || listed === 'files' || listed === 'commands'
  const index = useMemo(
    () => contextFiles(naming ? [...recentNotes, ...vault.entries] : [], id, ai.servers),
    [naming, recentNotes, vault.entries, id, ai.servers],
  )
  const { ranges, ids, servers } = useMemo(() => mentions(prompt.text, index), [prompt.text, index])
  const { entries: files } = attachments(ranges)
  const { passages: parts = [] } = prompt
  const labels = useMemo(() => partMentions(prompt.text, prompt.passages), [prompt.text, prompt.passages])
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
  // chat owns focus. The parts of the message are marked on their own.
  useHighlight(editor, focused ? selection : null, doc.text)

  const disabled =
    unavailable(options) ||
    (parts.length > partLimit && `Include at most ${partLimit} quotes and images.`) ||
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
    const query = empty ? startedName(value.slice(0, to)) : undefined
    if (query !== undefined && !codeAt(syntaxTree(state), to))
      picker.show({ kind: 'files', query, from: to - query.length - 1, to, source: 'mention' })
    else picker.close()
    if (changed) book.type(id, value, doc.text)
  }

  // Puts "@" and each name in place of a stretch of the prompt, as one step to undo.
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

  /** Adds a part to the message, and gives its label. */
  const labelOf = (part: Quoted) => partLabel(book.addPart(id, part, doc.text)).slice(1)
  /** The name of a file in the message. A picture is an image of the chat. */
  const nameOf = ({ id: file, path }: Entry) =>
    imagePath.test(path) ? labelOf({ from: 0, to: 0, quote: '', file, image: true }) : path

  function point(selected: Quoted, replace?: { from: number; to: number }) {
    if (locked) return
    const part = selectedPart(selected, doc.path, vault.entries)
    if (!isThere(doc.text, part)) return onError('Select this again. The note has changed.')
    const { from, to } = replace ?? searching ?? view.current!.state.selection.main
    // Restore the draft before making a single undoable edit in it.
    if (picker.picker) flushSync(finish)
    insert([labelOf(part)], from, to)
    view.current?.focus()
  }
  useImperativeHandle(insertPart, () => (part) => point(part))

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
    const pictures = files.filter(({ name }) => imagePath.test(name)).length
    if (files.length - pictures + ids.size > contextLimit)
      return onError(`Include at most ${contextLimit} files.`)
    if (pictures + parts.length > partLimit) return onError(`Include at most ${partLimit} quotes and images.`)
    const { uploadLimit } = session
    const invalid = files.find((file) => file.size > uploadLimit)
    if (invalid)
      return onError(`${invalid.name} exceeds the ${uploadLimit / 2 ** 20} MiB vault upload limit.`)
    const { from, to } = dropped
      ? { from: prompt.text.length, to: prompt.text.length }
      : (searching ?? view.current!.state.selection.main)
    finish()
    setUploading(true)
    const attached: Entry[] = []
    try {
      const folder = attachmentFolder(session.assets, doc.path)
      await uploadEach(
        files,
        async (file) => {
          const entry = await vault.upload(file, folder)
          attached.push(entry)
          return entry
        },
        onError,
      )
    } catch (error) {
      onError(errorMessage(error))
    } finally {
      setUploading(false)
      const { text } = book.get(id).drafts.prompt
      // A message can have come back into the field meanwhile. The files follow it then.
      const [start, end] = text === prompt.text ? [from, to] : [text.length, text.length]
      if (attached.length) insert(attached.map(nameOf), start, end)
    }
  }
  const drop = useEffectEvent((files: File[]) => void uploadFiles(files, true))
  // The parent composer attaches its ref after the prompt's layout effects.
  useEffect(
    () => fileDrop(root.current!, { receive: (files) => drop(files), disabled: locked }),
    [root, locked],
  )

  /** Takes names out of the text, as one step to undo. */
  function removeNames(names: { from: number; to: number }[]) {
    if (picker.picker) flushSync(finish)
    const field = view.current!
    field.dispatch({
      changes: names.map(({ from, to }) => ({ from, to: prompt.text[to] === ' ' ? to + 1 : to })),
      annotations: isolateHistory.of('full'),
    })
    field.focus()
  }
  function removePart(part: Passage) {
    removeNames(labels.filter(({ passage }) => partKey(passage) === partKey(part)))
    book.removePart(id, part)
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
    const picked = selection && selectedPart(selection, doc.path, vault.entries)
    const selected = picked && selectionChoice(picked, vault.entries, () => point(picked, shown))
    const room = ids.size < contextLimit
    switch (shown.kind) {
      case 'models':
        return matching(modelChoices(ai, use, prompt, set), query)
      case 'effort':
        return matching(effortChoices(use, set), query)
      case 'files': {
        // The "@" already names something.
        if (typed && [...ranges, ...labels, ...servers].some(({ from }) => from === shown.from)) return []
        const found = (room && findFiles?.(query, ids)) || []
        const offered = fileChoices(found, (file) => {
          // Restore the draft before making a single undoable edit in it.
          flushSync(finish)
          insert([nameOf(file)], shown.from, shown.to)
        })
        if (!typed) return offered
        const named = serverChoices(index.servers.values(), query, ({ name }) => {
          insert([name], shown.from, shown.to)
        })
        const known = [
          ...parts,
          ...book.parts(id, doc.text).filter((one) => !parts.some((part) => partKey(part) === partKey(one))),
        ]
        return [
          ...(selected && 'selection'.startsWith(query.toLowerCase()) ? [selected] : []),
          ...partChoices(known, query, vault.entries, (part) => point(part, shown)),
          ...named,
          ...offered,
        ]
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
          ...matching(selected ? [selected, ...commands] : commands, query, true),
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
    const sends = metaKey || ctrlKey
    const inCode = codeAt(ensureSyntaxTree(state, head) ?? syntaxTree(state), head) === 'fence'
    // In a code block Enter goes on with the code. Shift Enter does in a note what Enter does.
    if (!sends && (shiftKey || inCode)) {
      if (!continueBlock(field)) insertNewlineAndIndent(field)
    } else if (sends || !confirmBlank(field)) send()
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
    } else if (event.key === 'Escape') {
      handled()
      if (visible) finish()
      else if (writing) resize(false)
      else close()
    } else if (event.key === 'Backspace' && !prompt.text && !searching && !event.repeat && parts.length) {
      handled()
      removePart(parts.at(-1)!)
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
      {parts.length + files.length > 0 && (
        <Attached
          {...{ parts, files, vault }}
          remove={{
            part: removePart,
            file: (file) => removeNames(ranges.filter(({ entry }) => entry.id === file.id)),
            disabled: locked,
          }}
        />
      )}
      {uploading && (
        <div className="ai-hint" role="status">
          Adding files…
        </div>
      )}
      {disabled && !isBlank(prompt) && (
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
          around={around}
          mentions={ranges}
          labels={labels}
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
