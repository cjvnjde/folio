import { RecordedTime } from './VoiceRecorder'
import { useVoice, type VoiceNotes } from './voiceNotes'
import './voice.css'

/** Shows that a recording goes on while its recorder is out of sight, and leads back to it. */
export function VoicePill({ voice, open }: { voice: VoiceNotes; open: (id: string) => Promise<boolean> }) {
  const { recording, visible } = useVoice(voice)
  if (!recording || visible || recording.phase === 'saving') return null
  const { phase, note } = recording
  const label = phase === 'failed' ? 'The recording needs you' : 'Go to the recording'
  return (
    <button
      className={`voice-pill is-${phase}`}
      title={label}
      aria-label={label}
      onClick={() => void open(note).then((opened) => opened && voice.reveal())}
    >
      <span className="voice-dot" aria-hidden="true" />
      {phase === 'failed' ? '!' : <RecordedTime voice={voice} />}
    </button>
  )
}
