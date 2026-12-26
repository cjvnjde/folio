// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Place } from '../../voice/placing'
import type { VoiceNotes, VoiceState } from '../../voice/voiceNotes'
import { startRecorder } from './RecorderSlot'
import { openEditor } from '../testing/testMount'
import type { EditorProps } from '../types'

beforeEach(() => void vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null))

/** Voice notes that record at once. */
function fakeVoice() {
  const listeners = new Set<() => void>()
  let state: VoiceState = { visible: false }
  let place: (() => Place) | undefined
  const fake = {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    snapshot: () => state,
    seconds: () => 65,
    level: () => 0,
    live: () => true,
    see: vi.fn(),
    reveal: vi.fn(),
    stop: vi.fn(),
    record: async (note: string, place: Place) =>
      fake.set({ visible: true, recording: { id: 'one', note, place, phase: 'recording' } }),
    followWith: (now: () => Place) => {
      place = now
      return () => (place = undefined)
    },
    set: (next: VoiceState) => {
      state = next
      listeners.forEach((listener) => listener())
    },
    /** Where it would save the recording now. */
    where: () => place?.().before,
  }
  return { fake, voice: fake as unknown as VoiceNotes }
}

it('shows the recorder at the caret, and it moves with the text', async () => {
  const { fake, voice } = fakeVoice()
  const editor = await openEditor('One.\n\nTwo.', { voice })
  await editor.do((view) => view.dispatch({ selection: { anchor: 4 } }))
  const props = { voice, doc: { id: 'note' }, onError: vi.fn() } as unknown as EditorProps
  await editor.do((view) => startRecorder(view, props))
  const recorder = () => editor.host.querySelector('[aria-label="Voice recorder"]')
  expect(recorder()?.textContent).toContain('1:05')
  expect(fake.where()).toBe('One.')
  await editor.do((view) => view.dispatch({ changes: { from: 0, insert: 'Zero.\n\n' } }))
  expect(fake.where()).toBe('Zero.\n\nOne.')
  await editor.do((view) => view.dispatch({ changes: { from: 11, insert: ' More.' } }))
  expect(fake.where()).toBe('Zero.\n\nOne. More.')
  // Nothing of it is in the note.
  expect(editor.saved()).toBe('Zero.\n\nOne. More.\n\nTwo.')
  // The command leads back to it.
  await editor.do((view) => startRecorder(view, props))
  expect(fake.reveal).toHaveBeenCalledOnce()
  editor.host.querySelector<HTMLElement>('[aria-label="Stop recording"]')!.click()
  expect(fake.stop).toHaveBeenCalledOnce()
  await act(async () => fake.set({ visible: false }))
  expect(recorder()).toBeNull()
  await editor.close()
})

it('is there again when its note opens, and not in another one', async () => {
  const { fake, voice } = fakeVoice()
  await voice.record('note', { at: 0, before: '', after: '' })
  const editor = await openEditor('One.', { voice })
  expect(editor.host.querySelector('[aria-label="Voice recorder"]')).not.toBeNull()
  await editor.close()
  expect(fake.where()).toBeUndefined()

  await voice.record('other', { at: 0, before: '', after: '' })
  const second = await openEditor('One.', { voice })
  expect(second.host.querySelector('[aria-label="Voice recorder"]')).toBeNull()
  const onError = vi.fn()
  const props = { voice, doc: { id: 'note' }, onError } as unknown as EditorProps
  await second.do((view) => startRecorder(view, props))
  expect(onError).toHaveBeenCalledWith('Another recording is going on. Stop it first.')
  await second.close()
})

it('goes behind the mark of what was said before', async () => {
  const { fake, voice } = fakeVoice()
  const mark = '[Dictated 0:28](Talk.m4a)'
  const editor = await openEditor(`One.  ${mark}\n\nTwo.`, { voice })
  await editor.do((view) => view.dispatch({ selection: { anchor: 5 } }))
  const props = { voice, doc: { id: 'note' }, onError: vi.fn() } as unknown as EditorProps
  await editor.do((view) => startRecorder(view, props))
  expect(fake.where()).toBe(`One. ${mark}`)
  expect(editor.saved()).toBe(`One. ${mark}\n\nTwo.`)
  await editor.close()
})

it('takes the place of the caret in an empty line, until something is written there', async () => {
  const { voice } = fakeVoice()
  const editor = await openEditor('One.\n\n\n\nTwo.', { voice })
  await editor.do((view) => view.dispatch({ selection: { anchor: 6 } }))
  const props = { voice, doc: { id: 'note' }, onError: vi.fn() } as unknown as EditorProps
  await editor.do((view) => startRecorder(view, props))
  const alone = () => editor.host.querySelector('.folio-slot-line [aria-label="Voice recorder"]')
  expect(alone()).not.toBeNull()
  await editor.do((view) => view.dispatch({ changes: { from: 6, insert: 'Hm' } }))
  expect(alone()).toBeNull()
  await editor.close()
})
