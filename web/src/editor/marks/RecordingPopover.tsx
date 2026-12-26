import { useEffect, useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import type { EditorView } from '@codemirror/view'
import { Download, Trash } from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { saveFile } from '../../lib/saveFile'
import { BackCloses } from '../../ui/BackCloses'
import { takeFocus } from '../../ui/takeFocus'
import { keyboardClosed } from '../../ui/typing'
import { basename } from '../../vault/paths'
import { AudioPlayer } from '../../voice/AudioPlayer'
import { recordedAt, useTranscription } from '../../voice/voiceNotes'
import { render, unmount } from '../parts/reactWidget'
import type { EditorProps } from '../types'

interface Recording {
  /** The file, unless it is gone. */
  entry?: Entry
  props: EditorProps
  /** Whether its words can be asked for. */
  transcribes: boolean
  remove: () => void
}

// The open player. It is only drawn when someone asks for it.
let shown: { button: HTMLElement; close: () => void; gone: () => void } | undefined

function Sound({ entry, props }: { entry: Entry; props: EditorProps }) {
  const [url, setURL] = useState<string>()
  const [error, setError] = useState('')
  const { assetURL } = props
  useEffect(() => {
    let current = true
    assetURL(entry.id).then(
      (url) => current && setURL(url),
      (reason: unknown) => current && setError(errorMessage(reason)),
    )
    return () => void (current = false)
  }, [assetURL, entry.id])
  return error ? <p role="alert">{error}</p> : <AudioPlayer url={url} />
}

// Asks for the words, or tells why there are none.
function Words({ entry, props, asks }: { entry: Entry; props: EditorProps; asks: boolean }) {
  const voice = props.voice!
  const now = useTranscription(voice, entry.id)
  const failed = now?.state === 'failed'
  if (!failed && (now || !asks || !voice.transcribes)) return null
  return (
    <div className="folio-recording-words">
      {failed && <p role="alert">{now.error}</p>}
      <button onClick={() => voice.transcribe(entry.id, props.doc.id)}>
        {failed ? 'Try again' : 'Transcribe'}
      </button>
    </div>
  )
}

function RecordingPopover(
  props: Recording & {
    button: HTMLElement
    open: boolean
    close: () => void
    closed: () => void
    back: () => void
  },
) {
  const { button, open, entry, transcribes, remove, close, closed, back } = props
  const popup = useRef<HTMLDivElement>(null)
  const name = entry && basename(entry.path)
  async function download() {
    try {
      const url = await props.props.assetURL(entry!.id)
      saveFile(name!, url.startsWith('blob:') ? url : `${url}?download=1`)
    } catch (reason) {
      props.props.onError(errorMessage(reason))
    }
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(open) => open || close()}
      onOpenChangeComplete={(open) => open || closed()}
    >
      <Popover.Portal>
        <Popover.Positioner
          className="z-50"
          anchor={button}
          align="start"
          sideOffset={6}
          collisionPadding={10}
        >
          <Popover.Popup
            ref={popup}
            className="menu folio-recording"
            aria-label="Recording"
            initialFocus={() => {
              takeFocus(popup.current!.querySelector('button'))
              return false
            }}
            finalFocus={() => {
              back()
              return false
            }}
          >
            {entry ? <Sound entry={entry} props={props.props} /> : <p>The recording is gone.</p>}
            {entry && props.props.voice && <Words entry={entry} props={props.props} asks={transcribes} />}
            <div className="folio-recording-file">
              <span title={name}>{name && recordedAt(name)}</span>
              {entry && (
                <button className="icon" title="Download" aria-label="Download" onClick={download}>
                  <Download />
                </button>
              )}
              <button
                className="icon"
                title="Delete recording"
                aria-label="Delete recording"
                onClick={remove}
              >
                <Trash />
              </button>
            </div>
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Opens the player of a recording at its microphone. A second press closes it. */
export function openRecording(view: EditorView, button: HTMLElement, recording: Recording) {
  if (shown?.button === button) return shown.close()
  shown?.close()
  const host = document.createElement('span')
  // A phone keeps its keyboard as it was.
  const writing = view.hasFocus || !keyboardClosed()
  const back = () => writing && view.focus()
  const draw = (open: boolean) =>
    render(
      host,
      <RecordingPopover
        {...recording}
        button={button}
        open={open}
        close={() => player.close()}
        closed={() => unmount(host)}
        back={back}
      />,
    )
  const player = {
    button,
    close() {
      if (shown === player) shown = undefined
      button.setAttribute('aria-expanded', 'false')
      draw(false)
    },
    // There is nothing left that it could stand at while it fades out.
    gone() {
      shown = undefined
      unmount(host)
      // The editor is in the middle of the change that removes the microphone.
      queueMicrotask(back)
    },
  }
  shown = player
  button.setAttribute('aria-expanded', 'true')
  draw(true)
}

/** Closes the player when its microphone goes away. */
export function closeRecording(button: HTMLElement) {
  if (shown?.button === button) shown.gone()
}
