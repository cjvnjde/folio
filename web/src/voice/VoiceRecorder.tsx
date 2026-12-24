import { useEffect, useRef } from 'react'
import { LoaderCircle, Square, X } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import { saveFile } from '../lib/saveFile'
import { notify } from '../ui/Toasts'
import { Levels, RecordedTime } from './Levels'
import { useVoice, type VoiceNotes } from './voiceNotes'
import './voice.css'

/** The recorder at the caret, from the question for the microphone to the file. */
export function VoiceRecorder({ voice }: { voice: VoiceNotes }) {
  const { recording } = useVoice(voice)
  const root = useRef<HTMLSpanElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => voice.see(entry.isIntersecting))
    watch.observe(root.current!)
    return () => watch.disconnect()
  }, [voice])
  if (!recording) return null
  const { phase, silent, error, kept } = recording
  const paused = phase === 'paused'
  const active = phase === 'recording' || paused
  return (
    <span
      ref={root}
      className={`voice-recorder is-${phase}`}
      role="group"
      aria-label="Voice recorder"
      // The note keeps the focus, and a phone its keyboard.
      onMouseDown={(event) => event.preventDefault()}
    >
      {active ? (
        <button
          className="voice-pause"
          title={paused ? 'Continue' : 'Pause'}
          aria-label={paused ? 'Continue recording' : 'Pause recording'}
          onClick={paused ? voice.resume : voice.pause}
        >
          <span className="voice-dot" aria-hidden="true" />
          {silent ? <span role="status">No sound from the microphone</span> : <Levels meter={voice} />}
          <RecordedTime meter={voice} />
        </button>
      ) : (
        <span className="voice-message" role={error ? 'alert' : 'status'}>
          {phase === 'saving' && <LoaderCircle size={14} className="voice-working" />}
          {error ||
            (phase === 'starting'
              ? 'Waiting for the microphone…'
              : voice.transcribes
                ? 'Transcribing…'
                : 'Saving…')}
        </span>
      )}
      {phase === 'failed' && (
        <span className="voice-ways">
          <button onClick={voice.retry}>Try again</button>
          {kept ? (
            <button
              onClick={() =>
                void voice.download().then(
                  (file) => file && saveFile(file.name, file.blob),
                  (reason: unknown) => notify(errorMessage(reason)),
                )
              }
            >
              Download
            </button>
          ) : (
            <button onClick={() => picker.current?.click()}>Choose a recording</button>
          )}
          <input
            ref={picker}
            hidden
            type="file"
            accept="audio/*,.m4a,.mp3,.aac,.wav,.ogg,.opus,.flac"
            onChange={(event) => {
              const [file] = event.target.files ?? []
              if (file) void voice.use(file)
              event.target.value = ''
            }}
          />
        </span>
      )}
      {phase !== 'saving' && (
        <button
          className="icon"
          title={active ? 'Discard' : 'Cancel'}
          aria-label={active ? 'Discard recording' : 'Cancel'}
          onClick={voice.cancel}
        >
          <X />
        </button>
      )}
      {active && (
        <button className="voice-stop" title="Stop" aria-label="Stop recording" onClick={voice.stop}>
          <Square fill="currentColor" size={10} />
        </button>
      )}
    </span>
  )
}
