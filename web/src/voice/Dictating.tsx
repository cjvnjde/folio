import { useLayoutEffect, useRef } from 'react'
import { LoaderCircle, Mic, Square, X } from 'lucide-react'
import { takeFocus } from '../ui/takeFocus'
import type { Dictation, Speech } from './dictation'
import { Levels, RecordedTime } from './Levels'
import './voice.css'

/** The button beside "Send" to talk instead of typing. */
export function MicButton({ disabled, start }: { disabled: boolean; start: () => void }) {
  return (
    <button
      className="voice-mic"
      aria-label="Dictate"
      title="Dictate"
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={start}
    >
      <Mic size={18} />
    </button>
  )
}

/** Takes the place of a field while somebody talks into it, until its words are there. */
export function Dictating({
  dictation,
  field,
  speech: { phase, silent, error, again },
  cancel,
}: {
  dictation: Dictation
  field: string
  speech: Speech
  cancel: () => void
}) {
  const main = useRef<HTMLButtonElement>(null)
  // The field is hidden or read-only, so the focus must not stay there: a comment closes once
  // it is lost. Enter stops, and Escape throws it away.
  useLayoutEffect(() => {
    if (phase !== 'working') takeFocus(main.current)
  }, [phase])
  const working = phase === 'working'
  return (
    <div
      className={`voice-dictating is-${phase}`}
      role="group"
      aria-label="Dictation"
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }}
    >
      <button className="voice-round" title="Discard" aria-label="Discard dictation" onClick={cancel}>
        <X size={18} />
      </button>
      {phase === 'failed' ? (
        <>
          <p role="alert">{error}</p>
          <button ref={main} className="voice-again" onClick={() => dictation.retry(field)}>
            Try again
          </button>
        </>
      ) : (
        <>
          {again || silent ? (
            <p role="status">{again ? 'Transcribing…' : 'No sound'}</p>
          ) : (
            <Levels meter={dictation} />
          )}
          {!again && <RecordedTime meter={dictation} />}
          <button
            ref={main}
            className="voice-round"
            title={working ? 'Transcribing…' : 'Stop'}
            aria-label={working ? 'Transcribing' : 'Stop dictation'}
            disabled={working}
            onClick={() => dictation.stop(field)}
          >
            {working ? (
              <LoaderCircle size={16} className="voice-working" />
            ) : (
              <Square fill="currentColor" size={12} />
            )}
          </button>
        </>
      )}
    </div>
  )
}
