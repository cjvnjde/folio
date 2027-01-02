import { useSyncExternalStore } from 'react'
import { readStoredJSON, store } from '../lib/storage'

const storageKey = 'folio.audioVolume'

export interface AudioVolume {
  /** Last non-zero volume level restored on unmute (0 < level <= 1). */
  level: number
  muted: boolean
  /** Effective volume applied to `<audio>` elements (0 when muted). */
  value: number
}

const initial: AudioVolume = { level: 1, muted: false, value: 1 }

function normalize(raw: unknown): AudioVolume {
  if (!raw || typeof raw !== 'object') return initial
  const record = raw as { level?: unknown; muted?: unknown }
  const level =
    typeof record.level === 'number' && Number.isFinite(record.level) && record.level > 0 && record.level <= 1
      ? Math.round(record.level * 100) / 100
      : 1
  const muted = record.muted === true
  return { level, muted, value: muted ? 0 : level }
}

let current: AudioVolume = normalize(readStoredJSON(storageKey))
const listeners = new Set<() => void>()

function emit(next: AudioVolume, persist: boolean) {
  if (next.level === current.level && next.muted === current.muted) return
  current = next
  if (persist) {
    const isDefault = next.level === 1 && !next.muted
    store(storageKey, isDefault ? null : JSON.stringify({ level: next.level, muted: next.muted }))
  }
  for (const listener of listeners) listener()
}

let listeningStorage = false
function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!listeningStorage && typeof window !== 'undefined') {
    listeningStorage = true
    window.addEventListener('storage', (event) => {
      if (event.key !== storageKey && event.key !== null) return
      emit(normalize(readStoredJSON(storageKey)), false)
    })
  }
  return () => {
    listeners.delete(listener)
  }
}

const getSnapshot = () => current

/** Subscribes to the shared device audio volume and mute state. */
export function useAudioVolume(): AudioVolume {
  return useSyncExternalStore(subscribe, getSnapshot)
}

/** Sets the shared audio volume (0 mutes while preserving the previous level). */
export function setAudioVolume(next: number) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(next) ? next : 1))
  const rounded = Math.round(clamped * 100) / 100
  if (rounded <= 0) {
    const level = current.level > 0 ? current.level : 1
    emit({ level, muted: true, value: 0 }, true)
  } else {
    emit({ level: rounded, muted: false, value: rounded }, true)
  }
}

/** Toggles mute while keeping the previous non-zero volume level. */
export function toggleAudioMute() {
  if (current.muted) {
    const level = current.level > 0 ? current.level : 1
    emit({ level, muted: false, value: level }, true)
  } else {
    const level = current.level > 0 ? current.level : 1
    emit({ level, muted: true, value: 0 }, true)
  }
}

/** Resets shared audio volume to full unmuted state (used in tests). */
export function resetAudioVolume() {
  store(storageKey, null)
  emit(initial, false)
}
