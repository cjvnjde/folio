// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render } from '../ui/testing'
import { AudioPlayer } from './AudioPlayer'

it('takes a press on Play before it knows where the sound is', async () => {
  // jsdom plays nothing. A browser stops what plays once it gets an address.
  let paused = true
  const played: string[] = []
  const media = HTMLMediaElement.prototype
  vi.spyOn(media, 'paused', 'get').mockImplementation(() => paused)
  vi.spyOn(media, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    paused = false
    played.push(this.src)
  })
  vi.spyOn(media, 'pause').mockImplementation(() => void (paused = true))
  vi.spyOn(media, 'load').mockImplementation(() => {})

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
