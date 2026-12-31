import {
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { flushSync } from 'react-dom'
import { Maximize2, Minimize2 } from 'lucide-react'
import type { Passage } from '../api'
import { useChats } from '../chats/useChats'
import { fullKind } from '../editor/full/openFile'
import { useOpenFile } from '../editor/parts/fullView'
import { isThere, partKey, type Quoted, type SourceRange } from '../markdown/passages'
import { imagePath } from '../vault/fileTypes'
import { standalone } from '../vault/projects'
import { label, pageTitle } from '../vault/titles'
import { animateHeight } from './field/animateHeight'
import { Attached } from './message/Attached'
import { contextLimit, nameFor } from './message/context'
import { isBlank, type PromptDraft } from './message/drafts'
import { focusWithoutKeyboard } from './field/focusWithoutKeyboard'
import { MessageControls } from './field/MessageControls'
import { dictates, modelInUse, unavailable } from './state/models'
import { folderOf, openNote } from './state/ownChat'
import { asked, chatPending } from './state/pageState'
import { partLabel, partLimit, partMentions } from './message/parts'
import { selectedPart } from './message/partWords'
import {
  closestFirst,
  commandChoices,
  effortChoices,
  matching,
  modelChoices,
  partChoices,
  selectionChoice,
  type Choice,
} from './field/promptChoices'
import { PromptPicker } from './field/PromptPicker'
import { Queue } from './field/Queue'
import type { Surface } from './state/types'
import { useHighlight } from './message/useHighlight'
import { useMessageField, type MessageField } from './field/useMessageField'
import type { Picker } from './field/usePromptPicker'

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
  const { vault, session, editor, chatHost, onError } = options
  const { ai } = session
  const { prompt } = page.drafts
  const pending = chatPending(page)
  const question = asked(page)
  const use = modelInUse(options, prompt)
  const note = openNote(options)
  // What the message is about: a file, the note that is open, or without one that of the chat.
  const file = useOpenFile()?.id ?? options.file
  const { entries } = vault
  const covering = file && entries.find((entry) => entry.id === file)
  const folder = folderOf(id, entries)
  const subject = note ?? entries.find((entry) => entry.id === id)
  const about =
    (covering && `this ${fullKind(covering) ?? 'file'}`) ||
    (note && (pageTitle(standalone(note).title) || 'this note')) ||
    (!folder && subject && (pageTitle(standalone(subject).title) || 'this note'))
  const { passages: parts = [] } = prompt
  const labels = useMemo(() => partMentions(prompt.text, prompt.passages), [prompt.text, prompt.passages])

  // They are there before an "@" is typed, so the list doesn't change under it.
  const { chats } = useChats('all', focused && ai.configured && vault.online, vault.watch, Infinity)
  const apart = options.own ?? options.beside
  const here = apart?.id ?? page.conversationId

  // Native table selections disappear when the prompt receives focus.
  const [last, remember] = useState<SourceRange | null>(null)
  useLayoutEffect(() => {
    if (options.selection || !focused) remember(options.selection)
  }, [focused, options.selection])
  const selection = options.selection ?? (focused ? last : null)
  // Only the current browser selection needs a temporary highlight while
  // chat owns focus. The parts of the message are marked on their own.
  useHighlight(editor, focused ? selection : null, note?.text ?? '')

  const patch = (values: Partial<PromptDraft>) => book.prompt(id, values)
  /** Adds a part to the message, and gives its label. */
  const labelOf = (part: Quoted) => partLabel(book.addPart(id, part, note)).slice(1)
  const back = () => focusWithoutKeyboard(input.current)
  const disabled =
    unavailable(options) || (parts.length > partLimit && `Include at most ${partLimit} quotes and images.`)
  const field = useMessageField({
    name: id,
    text: prompt.text,
    read: () => book.get(id).drafts.prompt.text,
    write: (text) => book.type(id, text, note),
    ...{ book, options, root, input, focused, choices, back, otherKey },
    doc: subject ?? doc,
    servers: ai.servers,
    // A picture is an image of the chat.
    nameOf: (entry) =>
      entry.kind === 'asset' && imagePath.test(entry.path)
        ? labelOf({ from: 0, to: 0, quote: '', file: entry.id, image: true })
        : nameFor(entry),
    refuse(files, named) {
      const pictures = files.filter(({ name }) => imagePath.test(name)).length
      return (
        (files.length - pictures + named.size > contextLimit &&
          `Include at most ${contextLimit} files and folders.`) ||
        (pictures + parts.length > partLimit && `Include at most ${partLimit} quotes and images.`)
      )
    },
    ready: !disabled,
    send() {
      resize(false)
      back()
      expand(true)
      void book.send(id)
    },
  })
  const { picker, locked, view, attached: files } = field
  const problem = disabled || field.tooMany

  /** What is selected in the open note, which the chat has to know if it is not its own. */
  function picked(selected: Quoted): Quoted {
    const part = selectedPart(selected, note?.path ?? '', entries)
    return part.file || !note || note.id === id ? part : { ...part, note: note.id }
  }
  function point(selected: Quoted, replace?: { from: number; to: number }) {
    if (locked) return
    const part = picked(selected)
    if (!isThere(note?.text ?? '', part)) return onError('Select this again. The note has changed.')
    const { from, to } = replace ?? picker.searching ?? view.current!.state.selection.main
    // Restore the draft before making a single undoable edit in it.
    if (picker.picker) flushSync(picker.finish)
    field.insert([labelOf(part)], from, to)
    view.current?.focus()
  }
  useImperativeHandle(insertPart, () => (part) => point(part))

  function removePart(part: Passage) {
    field.removeNames(labels.filter(({ passage }) => partKey(passage) === partKey(part)))
    book.removePart(id, part)
  }

  function choices(field: MessageField, list: Picker): Choice[] {
    const { picker, room } = field
    const typed = list.source === 'mention'
    const query = typed ? list.query : list.query.replace(/^\/+/, '')
    const set = (values: Partial<PromptDraft>) => {
      patch(values)
      picker.finish()
    }
    const words = selection && picked(selection)
    const selected = words && selectionChoice(words, entries, () => point(words, list))
    switch (list.kind) {
      case 'models':
        return matching(modelChoices(ai, use, prompt, set), query)
      case 'effort':
        return matching(effortChoices(use, set), query)
      case 'files': {
        if (!typed) return field.files(query)
        // The "@" already names something.
        if (field.named(list.from) || labels.some(({ from }) => from === list.from)) return []
        const known = [
          ...parts,
          ...book.parts(id, note).filter((one) => !parts.some((part) => partKey(part) === partKey(one))),
        ]
        const pointed = [
          ...(selected && 'selection'.startsWith(query.toLowerCase()) ? [selected] : []),
          ...partChoices(known, query, vault.entries, (part) => point(part, list)),
        ]
        const others = field.chats(
          chats.filter((chat) => chat.id !== here),
          query,
        )
        const [servers, files] = [field.servers(query), field.files(query)]
        if (query) return [...pointed, ...servers, ...closestFirst(files, others, query)]
        const rest = [...servers, ...files]
        if (others.length && rest.length) rest[0] = { ...rest[0], apart: true }
        return [...pointed, ...others, ...rest]
      }
      case 'commands': {
        const commands = commandChoices(
          { room, files: field.more, model: ai.configured ? { ai, use } : undefined },
          {
            open: picker.open,
            upload: field.browse,
            newChat() {
              picker.finish()
              if (apart && (!apart.documentId || apart.folder)) return apart.create()
              book.selectChat(id)
              expand(false)
            },
          },
        )
        return [
          ...matching(selected ? [selected, ...commands] : commands, query, true),
          ...field.prompts(query),
        ]
      }
    }
  }

  function otherKey({ key, repeat }: KeyboardEvent) {
    if (key === 'Escape') {
      if (writing) resize(false)
      else close()
      return true
    }
    if (key !== 'Backspace' || prompt.text || repeat || !parts.length) return false
    removePart(parts.at(-1)!)
    return true
  }

  return (
    <div
      className="ai-prompt"
      onKeyDownCapture={field.keys}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) picker.close()
      }}
    >
      {(focused || chatHost || page.paused) && <Queue {...{ book, page, doc, options, input }} />}
      <PromptPicker state={picker} choices={field.items} model={use.model} />
      <div className="ai-prompt-body">
        {parts.length + files.length + field.pointed.length > 0 && (
          <Attached
            {...{ parts, files, vault }}
            chats={field.pointed}
            remove={{ part: removePart, file: field.removeFile, chat: field.removeChat, disabled: locked }}
          />
        )}
        {field.uploading && (
          <div className="ai-hint" role="status">
            Adding files…
          </div>
        )}
        {problem && !isBlank(prompt) && (
          <div className="ai-hint" role="status">
            {problem}
          </div>
        )}
        <MessageControls
          field={field}
          empty={
            question
              ? 'Or answer in your own words'
              : pending
                ? 'Next message'
                : about
                  ? `Work with ${about}`
                  : folder
                    ? `Chat in ${label(folder)}`
                    : 'Ask anything'
          }
          parts={labels}
          tall={writing}
          dictates={dictates(options)}
          said={(words) => book.said(id, words)}
          onMenu={onMenu}
          send={{
            label: question ? 'Answer' : page.pending ? 'Send after this answer' : 'Send to AI',
            stop: pending && !prompt.text.trim() ? () => pending.controller.abort() : undefined,
          }}
        />
        <button
          type="button"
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
      </div>
    </div>
  )
}
