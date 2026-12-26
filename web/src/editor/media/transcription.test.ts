// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import type { Transcription } from '../../voice/voiceJobs'
import type { VoiceNotes } from '../../voice/voiceNotes'
import { transcription } from './transcription'

const entry = { id: 'a', path: 'a.m4a' } as Entry

/** The line below a player, and a recording whose state the test sets. */
function open(note?: string) {
  let draw = () => {}
  const fake = {
    now: undefined as Transcription | undefined,
    transcription: () => fake.now,
    transcribe: vi.fn(),
    dismiss: vi.fn(),
    subscribe: (listener: () => void) => {
      draw = listener
      return () => (draw = () => {})
    },
  }
  const host = document.createElement('div')
  host.innerHTML = '<div></div>'
  const content = host.firstElementChild as HTMLElement
  const life = new AbortController()
  transcription(content, entry, fake as unknown as VoiceNotes, life.signal, note)
  const names = () => [...host.querySelectorAll('button')].map((b) => b.ariaLabel ?? b.textContent)
  return {
    fake,
    names,
    life,
    line: () => host.querySelector('.fr-transcription > span')?.textContent,
    click: (name: string) => [...host.querySelectorAll('button')][names().indexOf(name)].click(),
    show: (now?: Transcription) => {
      fake.now = now
      draw()
    },
  }
}

it('tells quietly how far they are', () => {
  const view = open('n')
  view.show({ state: 'waiting', offline: true })
  expect(view.line()).toBe('The text follows with a connection')
  expect(view.names()).toEqual(['Don’t transcribe'])
  view.show({ state: 'running', progress: 0.5 })
  expect(view.line()).toBe('Transcribing… 50%')
  view.show({ state: 'failed', error: 'The model is gone.' })
  expect(view.line()).toBe('The model is gone.')
  view.click('Try again')
  expect(view.fake.transcribe).toHaveBeenCalledWith('a', 'n')
  view.click('Dismiss')
  expect(view.fake.dismiss).toHaveBeenCalledWith('a')
  view.show()
  expect(view.line()).toBeUndefined()
  view.life.abort()
  view.show({ state: 'waiting' })
  expect(view.line()).toBeUndefined()
})

it('offers words that no note has a place for', () => {
  const view = open()
  view.show({ state: 'ready', words: 'Hello.' })
  expect(view.line()).toBe('The text has no place in a note')
  expect(view.names()).toEqual(['Copy text', 'Dismiss'])
})
