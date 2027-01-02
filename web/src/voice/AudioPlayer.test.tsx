// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { render } from '../ui/testing'
import { AudioPill, AudioPlayer, AudioVolumeControl } from './AudioPlayer'
import { resetAudioVolume, setAudioVolume } from './volume'

beforeEach(() => {
  resetAudioVolume()
  onTestFinished(() => {
    resetAudioVolume()
    vi.restoreAllMocks()
  })
})

/** jsdom plays nothing. A browser stops what plays once it gets an address. */
function media() {
  let paused = true
  const played: string[] = []
  const media = HTMLMediaElement.prototype
  vi.spyOn(media, 'paused', 'get').mockImplementation(() => paused)
  vi.spyOn(media, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    paused = false
    played.push(this.src)
  })
  vi.spyOn(media, 'pause').mockImplementation(() => void (paused = true))
  const load = vi.spyOn(media, 'load').mockImplementation(() => void (paused = true))
  return { played, load }
}

it('takes a press on Play before it knows where the sound is', async () => {
  const { played } = media()
  const { host, rerender } = render(<AudioPlayer />)
  const play = host.querySelector('button')!
  play.focus()
  expect(document.activeElement).toBe(play)
  await act(async () => play.click())
  rerender(<AudioPlayer url="blob:first" />)
  expect(played).toEqual(['', 'blob:first'])
  // Another sound waits for a press of its own.
  rerender(<AudioPlayer url="blob:second" />)
  expect(played).toHaveLength(2)
})

it('asks again for a sound that did not come, and forgets that for another one', async () => {
  const { played, load } = media()
  const { host, rerender } = render(<AudioPlayer url="/files/one" />)
  const fail = () => act(async () => void host.querySelector('audio')!.dispatchEvent(new Event('error')))
  const alert = () => host.querySelector('[role=alert]')
  await act(async () => void host.querySelector('audio')!.dispatchEvent(new Event('play')))
  await fail()
  expect(host.querySelector('button')!.ariaLabel).toBe('Play')
  expect(alert()!.textContent).toBe('Media unavailable or unsupported by this browser')
  await act(async () => host.querySelector('button')!.click())
  expect(alert()).toBeNull()
  expect(load).toHaveBeenCalledOnce()
  expect(played).toHaveLength(1)

  await fail()
  expect(alert()).not.toBeNull()
  rerender(<AudioPlayer url="/files/two" />)
  expect(alert()).toBeNull()
})

it('plays, shows progress fill, duration, and errors in AudioPill', async () => {
  const { played } = media()
  const { host, rerender } = render(<AudioPill url="/files/bonjour.mp3" label="bonjour" />)
  const audio = host.querySelector('audio')!
  const play = host.querySelector<HTMLButtonElement>('.audio-pill-main')!
  const fill = host.querySelector<HTMLElement>('.audio-pill-fill')!
  expect(play.ariaLabel).toBe('Play bonjour')
  expect(fill.style.getPropertyValue('--played')).toBe('0')

  await act(async () => play.click())
  expect(played).toEqual([new URL('/files/bonjour.mp3', location.href).href])

  Object.defineProperty(audio, 'duration', { value: 4, configurable: true })
  Object.defineProperty(audio, 'currentTime', { value: 1, configurable: true })
  await act(async () => {
    audio.dispatchEvent(new Event('play'))
    audio.dispatchEvent(new Event('durationchange'))
    audio.dispatchEvent(new Event('timeupdate'))
  })
  expect(play.ariaLabel).toBe('Pause bonjour')
  expect(fill.style.getPropertyValue('--played')).toBe('0.25')
  expect(host.querySelector('.audio-pill-meta')!.textContent).toBe('· 0:01')

  await act(async () => void audio.dispatchEvent(new Event('error')))
  expect(host.querySelector('[role=alert]')!.textContent).toBe('Unavailable')
  rerender(<AudioPill url="/files/merci.mp3" label="merci" />)
  expect(host.querySelector('[role=alert]')).toBeNull()
})

it('shares volume and mute across AudioPill and AudioPlayer, and restores previous level on unmute', async () => {
  media()
  const { host } = render(
    <div>
      <AudioPill url="/files/scramble.mp3" label="scramble" />
      <AudioPlayer url="/files/memo.m4a" />
      <AudioVolumeControl />
    </div>,
  )
  const audios = [...host.querySelectorAll('audio')]
  const slider = host.querySelector<HTMLInputElement>('.audio-volume input[type="range"]')!
  const mute = host.querySelector<HTMLButtonElement>('.audio-volume-mute')!
  const readout = host.querySelector<HTMLElement>('.audio-volume-value')!

  expect(audios.map((el) => [el.volume, el.muted])).toEqual([
    [1, false],
    [1, false],
  ])
  expect(readout.textContent).toBe('100%')
  expect(host.querySelector('.audio-pill-muted')).toBeNull()
  expect(host.querySelector('.audio-muted')).toBeNull()

  await act(async () => setAudioVolume(0.45))
  expect(slider.value).toBe('0.45')
  expect(readout.textContent).toBe('45%')
  expect(audios.map((el) => [el.volume, el.muted])).toEqual([
    [0.45, false],
    [0.45, false],
  ])
  expect(JSON.parse(localStorage.getItem('folio.audioVolume')!)).toEqual({ level: 0.45, muted: false })

  // Muting shows one-click unmute badges on both pill and block player.
  await act(async () => mute.click())
  expect(readout.textContent).toBe('0%')
  expect(audios.map((el) => [el.volume, el.muted])).toEqual([
    [0, true],
    [0, true],
  ])
  const pillUnmute = host.querySelector<HTMLButtonElement>('.audio-pill-muted')!
  const rowUnmute = host.querySelector<HTMLButtonElement>('.audio-muted')!
  expect(pillUnmute).not.toBeNull()
  expect(rowUnmute).not.toBeNull()

  // Clicking the pill's muted indicator restores the prior 45% volume.
  await act(async () => pillUnmute.click())
  expect(readout.textContent).toBe('45%')
  expect(audios.map((el) => [el.volume, el.muted])).toEqual([
    [0.45, false],
    [0.45, false],
  ])
  expect(host.querySelector('.audio-pill-muted')).toBeNull()
  expect(host.querySelector('.audio-muted')).toBeNull()

  // Setting volume to 0 also mutes while remembering 45%.
  await act(async () => setAudioVolume(0))
  expect(audios.map((el) => [el.volume, el.muted])).toEqual([
    [0, true],
    [0, true],
  ])
  await act(async () => host.querySelector<HTMLButtonElement>('.audio-muted')!.click())
  expect(audios.map((el) => [el.volume, el.muted])).toEqual([
    [0.45, false],
    [0.45, false],
  ])
})

it('keeps slider keys inside AudioVolumeControl while letting Escape close the parent menu', () => {
  const keys: string[] = []
  const { host } = render(
    <div onKeyDown={(event) => keys.push(event.key)}>
      <AudioVolumeControl />
    </div>,
  )
  const slider = host.querySelector<HTMLInputElement>('.audio-volume input[type="range"]')!
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  expect(keys).toEqual(['Escape'])
})
