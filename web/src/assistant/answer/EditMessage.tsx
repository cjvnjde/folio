import { useEffect, useMemo, useRef, useState } from 'react'
import type { ChatMessage, Passage } from '../../api'
import { useChats } from '../../chats/useChats'
import { partKey } from '../../markdown/passages'
import { imagePath } from '../../vault/fileTypes'
import { spaced } from '../../voice/placing'
import { focusWithoutKeyboard } from '../field/focusWithoutKeyboard'
import { MessageControls } from '../field/MessageControls'
import { PickerPopover } from '../field/PickerPopover'
import { commandChoices, matching, mentionChoices, partChoices, type Choice } from '../field/promptChoices'
import { useMessageField, type MessageField } from '../field/useMessageField'
import type { Picker } from '../field/usePromptPicker'
import { Attached } from '../message/Attached'
import { contextLimit, nameFor } from '../message/context'
import { isChanged } from '../message/drafts'
import { addPart, partLabel, partLimit, partMentions, retyped } from '../message/parts'
import { dictates } from '../state/models'
import { openNote } from '../state/ownChat'
import { staysOpen } from '../state/staysOpen'
import type { Setting } from './Answer'
import type { ChatActions } from './MessageTools'

/**
 * The field in place of a sent message that is being changed. It is the one of the chat, without what
 * belongs to the chat as a whole: its model, and a new one.
 */
export function EditMessage({
  message,
  actions,
  doc,
  options,
}: Setting & { message: ChatMessage; actions: ChatActions }) {
  const { book, editing, edit, change, onMenu } = actions
  const { text, passages: parts = [] } = editing!
  const { vault, session } = options
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLElement>(null)
  const [focused, setFocused] = useState(true)
  const name = `edit:${message.id}`
  const note = openNote(options)
  // What was taken out can come back with an undo.
  const seen = useRef(new Map<string, Passage>())
  for (const part of parts) seen.current.set(partKey(part), part)
  const known = () => [...book.parts(doc.id, note), ...seen.current.values()]
  // What it says by now, which can be newer than what shows.
  const now = () => {
    const { editing } = book.get(doc.id)
    return editing?.id === message.id ? editing : undefined
  }
  const { chats } = useChats('all', focused && vault.online, vault.watch, Infinity)
  const here = (options.own ?? options.beside)?.id ?? book.get(doc.id).conversationId
  const labels = useMemo(() => partMentions(text, parts), [text, parts])

  useEffect(() => {
    input.current!.focus({ preventScroll: true })
    root.current!.scrollIntoView({ block: 'nearest' })
  }, [])

  const labelOf = (file: string) => {
    const at = { from: 0, to: 0, quote: '', file, image: true }
    const before = now()!
    const { passage, passages } = addPart(at, before.passages, known())
    edit({ ...before, passages })
    return partLabel(passage).slice(1)
  }
  function cancel() {
    book.dictation.cancel(name)
    edit()
  }
  const field = useMessageField({
    name,
    text,
    read: () => now()?.text ?? '',
    write(text) {
      const before = now()
      if (before) edit({ ...before, ...retyped(before.passages, text, text.includes('@') ? known() : []) })
    },
    ...{ book, options, root, input, focused, choices },
    doc: note ?? vault.entries.find((entry) => entry.id === doc.id) ?? doc,
    servers: session.ai.servers,
    // A picture is an image of the chat.
    nameOf: (entry) =>
      entry.kind === 'asset' && imagePath.test(entry.path) ? labelOf(entry.id) : nameFor(entry),
    refuse(files, named) {
      const pictures = files.filter(({ name }) => imagePath.test(name)).length
      return (
        (files.length - pictures + named.size > contextLimit &&
          `Include at most ${contextLimit} files and folders.`) ||
        (pictures + parts.length > partLimit && `Include at most ${partLimit} quotes and images.`)
      )
    },
    ready: !!change && isChanged(message, editing!),
    send() {
      const { text, passages } = now()!
      change!(message, { text, passages })
    },
    back: () => focusWithoutKeyboard(input.current),
    otherKey({ key }) {
      if (key === 'Escape') cancel()
      return key === 'Escape'
    },
  })
  const { picker, controls, attached, pointed } = field

  function removePart(part: Passage) {
    const isIt = (one: Passage) => partKey(one) === partKey(part)
    field.removeNames(labels.filter(({ passage }) => isIt(passage)))
    const rest = now()!
    edit({ ...rest, passages: rest.passages?.filter((one) => !isIt(one)) })
  }

  function choices(field: MessageField, { kind, source, query, from, to }: Picker): Choice[] {
    if (kind === 'files') {
      if (source !== 'mention') return field.files(query)
      // The "@" already names something.
      if (field.named(from) || labels.some((one) => one.from === from)) return []
      const unique = new Map(known().map((part) => [partKey(part), part]))
      const pointed = partChoices([...unique.values()], query, vault.entries, (part) =>
        insert([partLabel(part).slice(1)], from, to),
      )
      return mentionChoices(field, { pointed, chats: chats.filter((chat) => chat.id !== here), query })
    }
    const wanted = query.replace(/^\/+/, '')
    const commands = commandChoices(
      { room: field.room, files: field.more },
      { open: field.picker.open, upload: field.browse },
    )
    return [...matching(commands, wanted, true), ...field.prompts(wanted)]
  }
  const insert = (names: string[], from: number, to: number) => field.insert(names, from, to)

  return (
    <div
      ref={root}
      className="ai-editing"
      data-drops
      onKeyDownCapture={field.keys}
      onFocus={() => setFocused(true)}
      onBlur={({ currentTarget, relatedTarget: next }) => {
        if (!currentTarget.contains(next) && !(next && staysOpen(next))) setFocused(false)
      }}
    >
      {parts.length + attached.length + pointed.length > 0 && (
        <Attached
          {...{ parts, vault }}
          files={attached}
          chats={pointed}
          remove={{
            part: removePart,
            file: field.removeFile,
            chat: field.removeChat,
            disabled: field.locked,
          }}
        />
      )}
      {(field.uploading || field.tooMany) && (
        <div className="ai-hint" role="status">
          {field.uploading ? 'Adding files…' : field.tooMany}
        </div>
      )}
      <MessageControls
        field={field}
        label="Edit message"
        adds="Add to the message"
        empty="Edit message"
        parts={labels}
        dictates={dictates(options)}
        said={(words) => {
          const before = now()
          if (before) edit({ ...before, text: before.text + spaced(before.text, words, '') })
        }}
        onMenu={onMenu}
        cancel={cancel}
        send={{ label: 'Send' }}
      />
      <PickerPopover state={picker} choices={field.items} anchor={controls} />
    </div>
  )
}
