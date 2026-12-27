// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render } from '../ui/testing'
import { AudioPlayer } from './AudioPlayer'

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
