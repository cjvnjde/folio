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
import { openAtMark, type AtMark } from '../parts/atMark'
import type { EditorProps } from '../types'

interface Recording {
  /** The file, unless it is gone. */
  entry?: Entry
  props: EditorProps
  /** Whether its words can be asked for. */
  transcribes: boolean
  remove: () => void
}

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

function RecordingPopover(props: Recording & AtMark) {
  const { button, root, finalFocus, entry, transcribes, remove } = props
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
    <Popover.Root {...root}>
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
            finalFocus={finalFocus}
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

/** Opens the player of a recording at its microphone. */
export function openRecording(view: EditorView, button: HTMLElement, recording: Recording) {
  // A phone keeps its keyboard as it was.
  const writing = view.hasFocus || !keyboardClosed()
  const back = () => writing && view.focus()
  openAtMark(button, back, (mark) => <RecordingPopover {...recording} {...mark} />)
}
