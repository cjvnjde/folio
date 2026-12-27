import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { transcribe } from '../api'
import { notify } from '../ui/Toasts'
import { Dictation } from './dictation'
import { microphoneBusy } from './recorder'
import { pieces } from './sound'
import { microphone } from './testing'

vi.mock('../api', () => ({ transcribe: vi.fn() }))
vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))
vi.mock('./recorder', () => import('./testing'))
vi.mock('./sound', () => ({
  finished: async (blob: Blob) => ({ blob, ext: 'm4a', seconds: 3 }),
  pieces: vi.fn(),
}))

const until = (check: () => void) => vi.waitFor(check, { interval: 2 })
const page = new EventTarget()
/** Whether the browser asks before it leaves the page. */
const asks = () => !page.dispatchEvent(new Event('beforeunload', { cancelable: true }))
const receive = vi.fn()
const keep = vi.fn()
let dictation: Dictation

beforeEach(() => {
  vi.clearAllMocks()
  microphone.refusal = undefined
  vi.stubGlobal('window', page)
  vi.mocked(transcribe).mockResolvedValue('Hello.')
  vi.mocked(pieces).mockImplementation(async function* (blob) {
    yield { file: new File([blob], 'audio.m4a'), until: Infinity, last: true, progress: 1 }
  })
  dictation = new Dictation()
})
afterEach(() => {
  dictation.close()
  if (asks()) throw new Error('It still keeps the page from closing.')
  vi.unstubAllGlobals()
})

async function speak(field = 'chat') {
  await dictation.start(field, keep)
  await microphone.recorder.give('sound')
}

it('gives the words to the field, and nothing stays', async () => {
  dictation.attach('chat', receive)
  await speak()
  expect(dictation.at('chat')).toEqual({ phase: 'recording', silent: false })
  expect(dictation.live()).toBe(true)
  expect(dictation.seconds()).toBe(1)
  expect(asks()).toBe(true)
  dictation.stop('chat')
  expect(dictation.at('chat')?.phase).toBe('working')
  await until(() => expect(receive).toHaveBeenCalledWith('Hello.', false))
  expect(await vi.mocked(transcribe).mock.calls[0][0].text()).toBe('sound')
  expect(dictation.at('chat')).toBeUndefined()
  expect(keep).not.toHaveBeenCalled()
})

it('tells the field when the words are to be sent', async () => {
  dictation.attach('chat', receive)
  await speak()
  dictation.stop('chat', true)
  await until(() => expect(receive).toHaveBeenCalledWith('Hello.', true))
})

it('holds what was said until it is text, but nothing without a microphone', async () => {
  microphone.permission = new Promise(() => {})
  void dictation.start('chat', keep)
  expect(dictation.holds('chat')).toBe(false)
  dictation.cancel('chat')
  microphone.permission = undefined
  microphone.refusal = new Error('No microphone.')
  await dictation.start('chat', keep)
  expect(dictation.at('chat')?.phase).toBe('failed')
  expect(dictation.holds('chat')).toBe(false)

  microphone.refusal = undefined
  vi.mocked(transcribe).mockRejectedValueOnce(new Error('No connection.'))
  await speak()
  expect(dictation.holds('chat')).toBe(true)
  dictation.stop('chat')
  expect(dictation.holds('chat')).toBe(true)
  await until(() => expect(dictation.at('chat')?.phase).toBe('failed'))
  expect(dictation.holds('chat')).toBe(true)
  dictation.retry('chat')
  await until(() => expect(dictation.at('chat')).toBeUndefined())
  expect(dictation.holds('chat')).toBe(false)
})

it('keeps the words of a field that goes away', async () => {
  const leave = dictation.attach('chat', receive)
  await speak()
  leave()
  await until(() => expect(keep).toHaveBeenCalledWith('Hello.'))
  expect(receive).not.toHaveBeenCalled()
})

it('throws everything away when it is discarded', async () => {
  dictation.attach('chat', receive)
  await speak()
  dictation.cancel('chat')
  expect(dictation.at('chat')).toBeUndefined()
  await speak()
  // Also while it waits for the words.
  let finish!: (words: string) => void
  vi.mocked(transcribe).mockReturnValue(new Promise((resolve) => (finish = resolve)))
  dictation.stop('chat')
  await until(() => expect(transcribe).toHaveBeenCalledOnce())
  dictation.cancel('chat')
  finish('Hello.')
  await new Promise((resolve) => setTimeout(resolve, 5))
  expect(receive).not.toHaveBeenCalled()
})

it('keeps the sound after a failure, and goes on where it was', async () => {
  dictation.attach('chat', receive)
  vi.mocked(pieces).mockImplementation(async function* (blob, _ext, from) {
    const file = new File([blob], 'audio.m4a')
    if (!from) yield { file, until: 600, last: false, progress: 0.5 }
    yield { file, until: Infinity, last: true, progress: 1 }
  })
  vi.mocked(transcribe).mockResolvedValueOnce('One.').mockRejectedValueOnce(new Error('No connection.'))
  await speak()
  dictation.stop('chat')
  await until(() => expect(dictation.at('chat')).toEqual({ phase: 'failed', error: 'No connection.' }))
  expect(asks()).toBe(true)
  dictation.retry('chat')
  expect(dictation.at('chat')).toEqual({ phase: 'working', again: true })
  await until(() => expect(receive).toHaveBeenCalledWith('One. Hello.', false))
  expect(transcribe).toHaveBeenCalledTimes(3)
})

it('records again when nobody was heard, or when there was no microphone', async () => {
  dictation.attach('chat', receive)
  vi.mocked(transcribe).mockResolvedValueOnce('')
  await speak()
  dictation.stop('chat')
  await until(() => expect(dictation.at('chat')?.error).toBe('Nobody was heard.'))
  microphone.refusal = new Error('No microphone.')
  dictation.retry('chat')
  await until(() => expect(dictation.at('chat')?.error).toBe('No microphone.'))
  microphone.refusal = undefined
  dictation.retry('chat')
  await until(() => expect(dictation.at('chat')?.phase).toBe('recording'))
})

it('has one microphone for all fields and notes', async () => {
  vi.mocked(microphoneBusy).mockReturnValueOnce(true)
  await dictation.start('comment', keep)
  expect(dictation.at('comment')).toBeUndefined()
  expect(notify).toHaveBeenCalledWith('Another one.')
})

it('uses what it has when the recording ends by itself', async () => {
  dictation.attach('chat', receive)
  await speak()
  microphone.recorder.stop('The microphone was turned off.')
  await until(() => expect(receive).toHaveBeenCalledWith('Hello.', false))
  expect(notify).toHaveBeenCalledWith('The microphone was turned off.')
})
