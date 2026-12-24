import { useEffect, useRef, useState } from 'react'
import { Pause, Play, Square, X } from 'lucide-react'
import { errorMessage } from '../lib/errors'
import { saveFile } from '../lib/saveFile'
import { notify } from '../ui/Toasts'
import { useVoice, type VoiceNotes } from './voiceNotes'
import './voice.css'

/** For example "1:05" or "1:02:09". */
export function clock(seconds: number) {
  const total = Math.floor(seconds)
  const two = (value: number) => String(value).padStart(2, '0')
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes}:${two(total % 60)}`
  return `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(total % 60)}`
}

/** The length of the recording. It moves by itself. */
export function RecordedTime({ voice }: { voice: VoiceNotes }) {
  const [time, setTime] = useState(() => clock(voice.seconds()))
  useEffect(() => {
    const timer = setInterval(() => setTime(clock(voice.seconds())), 250)
    return () => clearInterval(timer)
  }, [voice])
  return (
    <span className="voice-time" role="timer">
      {time}
    </span>
  )
}

const bar = 3
const gap = 2

/** How loud it was in the last seconds, the newest on the right. */
function Levels({ voice }: { voice: VoiceNotes }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const host = canvas.current!
    const levels: number[] = []
    const draw = () => {
      const context = host.getContext('2d')
      if (!context) return
      const { clientWidth: width, clientHeight: height } = host
      const scale = devicePixelRatio
      host.width = width * scale
      host.height = height * scale
      context.scale(scale, scale)
      context.fillStyle = getComputedStyle(host).color
      const room = Math.ceil(width / (bar + gap))
      levels.splice(0, levels.length - room)
      for (let i = 0; i < room; i++) {
        const level = levels.at(-1 - i) ?? 0
        const size = Math.max(bar, level * height)
        context.globalAlpha = level ? 1 : 0.35
        context.beginPath()
        context.roundRect(width - (i + 1) * (bar + gap) + gap, (height - size) / 2, bar, size, bar / 2)
        context.fill()
      }
    }
    draw()
    const timer = setInterval(() => {
      // While it pauses, the last seconds stay.
      if (voice.snapshot().recording?.phase === 'recording') levels.push(voice.level())
      draw()
    }, 100)
    return () => clearInterval(timer)
  }, [voice])
  return <canvas ref={canvas} className="voice-levels" aria-hidden="true" />
}

/** The recorder in the note, from the question for the microphone to the file. */
export function VoiceRecorder({ voice }: { voice: VoiceNotes }) {
  const { recording } = useVoice(voice)
  const root = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => voice.see(entry.isIntersecting))
    watch.observe(root.current!)
    return () => watch.disconnect()
  }, [voice])
  if (!recording) return null
  const { phase, silent, error, kept } = recording
  const active = phase === 'recording' || phase === 'paused'
  return (
    <div
      ref={root}
      className={`voice-recorder is-${phase}`}
      role="group"
      aria-label="Voice recorder"
      // The note keeps the focus, and a phone its keyboard.
      onMouseDown={(event) => event.preventDefault()}
    >
      {active ? (
        <>
          <span className="voice-dot" aria-hidden="true" />
          <RecordedTime voice={voice} />
          {silent ? <p role="status">No sound from the microphone</p> : <Levels voice={voice} />}
        </>
      ) : (
        <p role={error ? 'alert' : 'status'}>
          {error || (phase === 'starting' ? 'Waiting for the microphone…' : 'Saving…')}
        </p>
      )}
      {phase === 'failed' && (
        <div className="voice-ways">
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
        </div>
      )}
      {phase !== 'saving' && (
        <div className="voice-tools">
          <button
            className="icon"
            title={active ? 'Discard' : 'Cancel'}
            aria-label={active ? 'Discard recording' : 'Cancel'}
            onClick={voice.cancel}
          >
            <X />
          </button>
          {active && (
            <>
              <button
                className="icon"
                title={phase === 'paused' ? 'Continue' : 'Pause'}
                aria-label={phase === 'paused' ? 'Continue recording' : 'Pause recording'}
                onClick={phase === 'paused' ? voice.resume : voice.pause}
              >
                {phase === 'paused' ? <Play /> : <Pause />}
              </button>
              <button
                className="voice-stop"
                title="Stop and save"
                aria-label="Stop and save"
                onClick={voice.stop}
              >
                <Square fill="currentColor" size={12} />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
