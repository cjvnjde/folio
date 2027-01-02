// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { render } from '../../ui/testing'
import { resetAudioVolume } from '../../voice/volume'
import { AudioRow } from './AudioRow'

beforeEach(() => {
  resetAudioVolume()
  onTestFinished(() => {
    resetAudioVolume()
    vi.restoreAllMocks()
  })
})

it('shows shared volume control in the inline audio pill menu without closing on mute toggle', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  const { host } = render(
    <AudioRow name="scramble.mp3" url="/files/scramble.mp3" inline actions={{ download: vi.fn() }} />,
  )
  const audio = host.querySelector('audio')!
  const more = host.querySelector<HTMLButtonElement>('.audio-pill-more')!
  expect(more).not.toBeNull()

  await act(async () => more.click())
  const popup = document.querySelector('.menu')!
  expect(popup).not.toBeNull()

  const mute = popup.querySelector<HTMLButtonElement>('.audio-volume-mute')!
  const slider = popup.querySelector<HTMLInputElement>('.audio-volume input[type="range"]')!
  expect(mute).not.toBeNull()
  expect(slider.value).toBe('1')

  // Toggling mute keeps the menu open and shows the inline unmute indicator.
  await act(async () => mute.click())
  expect(document.querySelector('.menu')).not.toBeNull()
  expect(audio.muted).toBe(true)
  expect(host.querySelector('.audio-pill-muted')).not.toBeNull()

  // Clicking the pill's inline muted indicator unmutes right away.
  await act(async () => host.querySelector<HTMLButtonElement>('.audio-pill-muted')!.click())
  expect(audio.muted).toBe(false)
  expect(host.querySelector('.audio-pill-muted')).toBeNull()
})
