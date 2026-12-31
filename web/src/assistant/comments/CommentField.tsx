import { useEffect, useRef, type RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import { keyboardClosed } from '../../ui/typing'
import { Attached } from '../message/Attached'
import { contextLimit } from '../message/context'
import { MessageControls } from '../field/MessageControls'
import { dictates } from '../state/models'
import type { Pending } from '../state/pageState'
import { commandChoices, matching, type Choice } from '../field/promptChoices'
import { PromptPicker } from '../field/PromptPicker'
import type { Subject, Surface } from '../state/types'
import { useMessageField, type MessageField } from '../field/useMessageField'
import type { Picker } from '../field/usePromptPicker'

interface Props extends Pick<Surface, 'book' | 'options'> {
  doc: Subject
  /** The thread that it writes in. */
  thread: string
  label: string
  placeholder: string
  text: string
  /** The card of the comment. Files can be dropped anywhere on it. */
  card: RefObject<HTMLElement | null>
  input: RefObject<HTMLElement | null>
  focused: boolean
  /** Whether the assistant reads it. */
  asks: boolean
  readOnly: boolean
  /** The answer on its way, which the button stops. */
  pending?: Pending
  sendLabel: string
  sendDisabled: boolean
  send: () => void
}

/**
 * The field for a comment or a reply. It can do what the one of the chat can, without what belongs
 * to a longer conversation: parts of the page, another model and a new chat.
 */
export function CommentField({
  book,
  options,
  doc,
  thread,
  label,
  placeholder,
  text,
  card,
  input,
  focused,
  asks,
  readOnly,
  pending,
  sendLabel,
  sendDisabled,
  send,
}: Props) {
  const { vault, session } = options
  const field = useMessageField({
    name: thread,
    text,
    read: () => book.get(doc.id).drafts.inputs[thread]?.text ?? '',
    write: (text) => book.input(doc.id, thread, text),
    ...{ book, doc, options, input, focused, readOnly, choices, send },
    root: card,
    servers: asks ? session.ai.servers : undefined,
    limited: asks,
    refuse: (files, named) =>
      asks &&
      files.length + named.size > contextLimit &&
      `Include at most ${contextLimit} files and folders.`,
    ready: !sendDisabled && !readOnly,
    // A phone gets its keyboard back only for who wants to type.
    back() {
      if (!keyboardClosed()) input.current?.focus({ preventScroll: true })
    },
  })
  const { picker, attached, controls } = field
  const box = useRef<HTMLDivElement>(null)

  // It grows while someone writes, and its buttons are at the bottom.
  useEffect(() => {
    let height = Infinity
    const observer = new ResizeObserver(([{ target }]) => {
      const { clientHeight } = target
      if (clientHeight > height && target.contains(document.activeElement))
        target.scrollIntoView({ block: 'nearest' })
      height = clientHeight
    })
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [])

  function choices(field: MessageField, { kind, source, query, from }: Picker): Choice[] {
    if (kind === 'files') {
      if (source !== 'mention') return field.files(query)
      // The "@" already names something.
      return field.named(from) ? [] : [...field.servers(query), ...field.files(query)]
    }
    const wanted = query.replace(/^\/+/, '')
    const commands = commandChoices(
      { room: field.room, files: field.more },
      { open: field.picker.open, upload: field.browse },
    )
    return [...matching(commands, wanted, true), ...(asks ? field.prompts(wanted) : [])]
  }

  return (
    <div
      ref={box}
      className="ai-comment-field"
      onKeyDownCapture={field.keys}
      onBlur={({ currentTarget, relatedTarget: next }) => {
        if (!currentTarget.contains(next) && !next?.closest('.ai-picker')) picker.close()
      }}
    >
      <div className="ai-compact">
        {attached.length > 0 && (
          <Attached
            files={attached}
            vault={vault}
            remove={{ file: field.removeFile, disabled: field.locked }}
          />
        )}
        <MessageControls
          field={field}
          label={label}
          adds="Add to the comment"
          empty={placeholder}
          dictates={dictates(options)}
          said={(words) => book.said(doc.id, words, thread)}
          send={{ label: sendLabel, stop: pending && (() => pending.controller.abort()) }}
        />
      </div>
      {/* The card has an edge that would cut it off. */}
      <Popover.Root open={!!picker.shown}>
        <Popover.Portal>
          <Popover.Positioner
            className="ai-menu-anchor"
            anchor={controls}
            align="start"
            sideOffset={6}
            collisionPadding={8}
          >
            {/* The focus stays in the field, which points at the option to use. */}
            <Popover.Popup role="presentation" initialFocus={false} finalFocus={false}>
              <PromptPicker state={picker} choices={field.items} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {field.uploading && (
        <div className="ai-hint" role="status">
          Adding files…
        </div>
      )}
      {field.tooMany && (
        <div className="ai-hint" role="status">
          {field.tooMany}
        </div>
      )}
    </div>
  )
}
