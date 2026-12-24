import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Pause, Play } from 'lucide-react'
import { clock } from './clock'
import './voice.css'

/** Plays a sound of the vault: a button, the place in it and its length, on one line. */
export function AudioPlayer({ url, children }: { url?: string; children?: ReactNode }) {
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState(0)
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    const player = audio.current!
    if (!url) return
    // Play can be pressed before the address of the sound is known, and a new one stops it.
    const wanted = !player.paused
    player.src = url
    if (wanted) player.play().catch(() => undefined)
    // Stops the sound and the download.
    return () => {
      player.pause()
      player.removeAttribute('src')
      player.load()
    }
  }, [url])
  const toggle = () => {
    const player = audio.current!
    if (player.paused) player.play().catch(() => undefined)
    else player.pause()
  }
  const label = playing ? 'Pause' : 'Play'
  return (
    <span className="audio-player">
      <button className="audio-play" title={label} aria-label={label} disabled={broken} onClick={toggle}>
        {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
      </button>
      {children}
      {broken ? (
        <span className="audio-broken" role="alert">
          This browser can’t play it.
        </span>
      ) : (
        <>
          <input
            type="range"
            aria-label="Position"
            aria-valuetext={`${clock(time)} of ${clock(length)}`}
            min={0}
            max={length || 1}
            step="any"
            value={time}
            disabled={!length}
            style={{ '--played': length ? time / length : 0 } as CSSProperties}
            onChange={({ target }) => {
              audio.current!.currentTime = Number(target.value)
              setTime(Number(target.value))
            }}
          />
          <span className="audio-time">{clock(time || length)}</span>
        </>
      )}
      <audio
        ref={audio}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={({ currentTarget }) => setTime(currentTarget.currentTime)}
        onDurationChange={({ currentTarget: { duration } }) =>
          setLength(Number.isFinite(duration) ? duration : 0)
        }
        onEnded={() => setTime(0)}
        onError={() => setBroken(true)}
      />
    </span>
  )
}
