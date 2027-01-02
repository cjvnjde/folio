import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react'
import { Pause, Play, Volume1, Volume2, VolumeX } from 'lucide-react'
import { clock } from './clock'
import { setAudioVolume, toggleAudioMute, useAudioVolume } from './volume'
import './voice.css'

/** For a sound or film that is not here. The browser doesn't tell why. */
export const unplayable = 'Media unavailable or unsupported by this browser'

function useAudio(url?: string) {
  const audio = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState(0)
  // The address that gave no sound.
  const [failed, setFailed] = useState<string>()
  const broken = !!url && failed === url
  const { value: volume, muted } = useAudioVolume()
  useEffect(() => {
    const player = audio.current!
    player.muted = muted
    player.volume = volume
  }, [muted, volume])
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
    if (broken) {
      setFailed(undefined)
      // Without it the browser doesn't ask for the sound again.
      player.load()
    }
    if (player.paused) player.play().catch(() => undefined)
    else player.pause()
  }
  const seek = (next: number) => {
    audio.current!.currentTime = next
    setTime(next)
  }
  const element = (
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
      onError={() => {
        setFailed(url)
        setPlaying(false)
      }}
    />
  )
  return { playing, time, length, broken, muted, toggle, seek, element }
}

/** Shared volume slider and mute toggle for the audio actions menu. */
export function AudioVolumeControl() {
  const { value, muted } = useAudioVolume()
  const percent = Math.round(value * 100)
  const Icon = muted || value === 0 ? VolumeX : value < 0.5 ? Volume1 : Volume2
  const muteLabel = muted ? 'Unmute audio' : 'Mute audio'
  const stop = (event: SyntheticEvent) => event.stopPropagation()
  const keyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
  }
  return (
    <div
      className="audio-volume"
      onClick={stop}
      onContextMenu={stop}
      onFocus={stop}
      onKeyDown={keyDown}
      onMouseDown={stop}
      onMouseUp={stop}
      onPointerDown={stop}
    >
      <button
        type="button"
        className={`audio-volume-mute${muted ? ' is-muted' : ''}`}
        aria-label={muteLabel}
        title={muteLabel}
        onClick={toggleAudioMute}
      >
        <Icon size={15} />
      </button>
      <input
        type="range"
        aria-label="Volume"
        aria-valuetext={muted ? 'Muted' : `${percent}%`}
        min={0}
        max={1}
        step={0.05}
        value={value}
        style={{ '--level': value } as CSSProperties}
        onChange={({ target }) => setAudioVolume(Number(target.value))}
      />
      <span className="audio-volume-value">{percent}%</span>
    </div>
  )
}

/** Plays a sound of the vault: a button, the place in it and its length, on one line. */
export function AudioPlayer({ url, children }: { url?: string; children?: ReactNode }) {
  const { playing, time, length, broken, muted, toggle, seek, element } = useAudio(url)
  const label = playing ? 'Pause' : 'Play'
  return (
    <span className="audio-player">
      <button type="button" className="audio-play" title={label} aria-label={label} onClick={toggle}>
        {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
      </button>
      {children}
      {broken ? (
        <span className="audio-broken" role="alert">
          {unplayable}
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
            onChange={({ target }) => seek(Number(target.value))}
          />
          <span className="audio-time">{clock(time || length)}</span>
        </>
      )}
      {muted && (
        <button
          type="button"
          className="icon audio-muted"
          aria-label="Unmute audio"
          title="Muted — click to unmute"
          onClick={toggleAudioMute}
        >
          <VolumeX size={15} />
        </button>
      )}
      {element}
    </span>
  )
}

/** Compact inline audio pill with a background progress fill. */
export function AudioPill({ url, label, trailing }: { url?: string; label: string; trailing?: ReactNode }) {
  const { playing, time, length, broken, muted, toggle, element } = useAudio(url)
  const action = playing ? 'Pause' : 'Play'
  return (
    <span
      className={`audio-pill${playing ? ' is-playing' : ''}${trailing || muted ? '' : ' is-solo'}`}
      role="group"
      aria-label={label}
      tabIndex={-1}
    >
      <span className="audio-pill-track" aria-hidden="true">
        <span
          className="audio-pill-fill"
          style={{ '--played': length ? time / length : 0 } as CSSProperties}
        />
      </span>
      <button
        type="button"
        className="audio-pill-main"
        aria-label={`${action} ${label}`}
        title={broken ? unplayable : `${action} ${label}`}
        onClick={toggle}
      >
        <span className="audio-pill-play" aria-hidden="true">
          {playing ? (
            <Pause size={9} fill="currentColor" />
          ) : (
            <Play size={9} fill="currentColor" className="audio-pill-play-icon" />
          )}
        </span>
        <span className="audio-pill-text">
          <span className="audio-pill-name">{label}</span>
          {broken ? (
            <span className="audio-pill-meta is-error" role="alert">
              Unavailable
            </span>
          ) : (
            length > 0 && <span className="audio-pill-meta">· {clock(time || length)}</span>
          )}
        </span>
      </button>
      {muted && (
        <button
          type="button"
          className="audio-pill-muted"
          aria-label="Unmute audio"
          title="Muted — click to unmute"
          onClick={toggleAudioMute}
        >
          <VolumeX />
        </button>
      )}
      {trailing}
      {element}
    </span>
  )
}
