import { useLayoutEffect } from 'react'
import { Plus, X } from 'lucide-react'
import { Send } from '../../ui/Send'
import { Dictating, MicButton } from '../../voice/Dictating'
import { animateHeight } from './animateHeight'
import type { PartMention } from './promptDecorations'
import { PromptEditor } from './PromptEditor'
import { searchLabels } from './PromptPicker'
import type { Field } from './useMessageField'

const noParts: PartMention[] = []

/** A message that is being written, with its buttons: what to add, talking and sending. */
export function MessageControls({
  field,
  label = 'Message',
  adds = 'Prompt options',
  empty,
  parts = noParts,
  tall = false,
  dictates,
  said,
  onMenu,
  cancel,
  send,
}: {
  field: Field
  /** What a screen reader calls the field, and what it says while it is empty. */
  label?: string
  /** The same for the button with what to add. */
  adds?: string
  empty: string
  /** The parts of the page that the text points at. */
  parts?: PartMention[]
  /** The field has all the height of its place. */
  tall?: boolean
  /** Whether it can be filled by talking. */
  dictates: boolean
  /** Keeps words that come once the field is gone. */
  said: (words: string) => void
  onMenu?: (open: boolean) => void
  /** Drops what is written. */
  cancel?: () => void
  send: { label: string; stop?: () => void }
}) {
  const { name, text, picker, controls, view, input, speech, dictation, locked, visible, marked, items } =
    field
  const { searching } = picker
  const speaking = !!speech
  useLayoutEffect(() => {
    const parent = controls.current!
    const area = input.current!
    let lastWidth = -1
    let lastMultiline: boolean | undefined
    const size = (force = false) => {
      if (tall || searching || speaking) {
        if (lastMultiline !== tall) {
          lastMultiline = tall
          parent.classList.toggle('is-multiline', tall)
        }
        return
      }
      if (!view.current) return
      const width = parent.clientWidth
      if (!force && width === lastWidth) return
      lastWidth = width
      let multiline = view.current.state.doc.lines > 1
      if (!multiline && text) {
        const had = parent.classList.contains('is-multiline')
        // Always test wrapping at inline width, not the wider second row.
        if (had) parent.classList.remove('is-multiline')
        const line = parseFloat(getComputedStyle(view.current.scrollDOM).lineHeight) || 24
        multiline = area.scrollHeight > 1.7 * line
        if (had && multiline) parent.classList.add('is-multiline')
      }
      lastMultiline = multiline
      if (parent.classList.contains('is-multiline') !== multiline)
        parent.classList.toggle('is-multiline', multiline)
    }
    size(true)
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        size(false)
      })
    })
    observer.observe(parent)
    observer.observe(area)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [controls, view, input, tall, searching, speaking, text])

  return (
    <div
      className="ai-controls"
      ref={controls}
      data-speaking={speech && (text ? 'below' : 'alone')}
      onPasteCapture={field.paste}
    >
      <input
        hidden
        multiple
        type="file"
        ref={field.upload}
        onChange={(event) => {
          void field.uploadFiles(Array.from(event.currentTarget.files!))
          event.currentTarget.value = ''
        }}
      />
      <button
        className="ai-add"
        aria-label={adds}
        title={adds}
        aria-expanded={visible}
        disabled={locked}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => (visible ? picker.finish() : picker.open('commands'))}
      >
        <Plus size={21} />
      </button>
      <PromptEditor
        id={name}
        label={label}
        states={field.states}
        input={input}
        view={view}
        text={text}
        around={field.around}
        mentions={field.ranges}
        labels={parts}
        chats={field.pointed}
        servers={field.mentioned}
        skills={field.invoked}
        query={searching?.query}
        hint={searching ? `${searchLabels[searching.kind]}…` : undefined}
        empty={empty}
        locked={locked}
        focused={field.focused}
        list={visible ? picker.listId : undefined}
        active={visible && marked ? `${picker.listId}-${picker.active(items.length)}` : undefined}
        command={(query) => picker.open('commands', query)}
        change={field.change}
        onMenu={onMenu}
      />
      {speech ? (
        <Dictating
          {...{ dictation, speech }}
          field={name}
          cancel={() => {
            animateHeight(controls.current, () => dictation.cancel(name))
            field.back()
          }}
        />
      ) : (
        dictates && (
          <MicButton
            disabled={locked}
            start={() => animateHeight(controls.current, () => void dictation.start(name, said))}
          />
        )
      )}
      {cancel && !speech && (
        <button className="ai-cancel" aria-label="Cancel" title="Cancel" onClick={cancel}>
          <X size={18} />
        </button>
      )}
      <Send
        label={send.label}
        stop={speech ? undefined : send.stop}
        disabled={visible ? !marked : !field.canSend}
        send={field.send}
      />
    </div>
  )
}
