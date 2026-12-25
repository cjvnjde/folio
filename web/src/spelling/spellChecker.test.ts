// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '../session/session'
import { OwnDictionaries } from './ownDictionaries'
import { OwnWords } from './ownWords'
import { SpellChecker } from './spellChecker'
import type { Answer, Question } from './spelling.worker'

// Stands in for the worker. A word with a "z" is wrong. Words wait for the dictionaries.
class FakeWorker {
  static all: FakeWorker[] = []
  static broken = false
  asked: Question[] = []
  private ready!: () => void
  private readonly dictionaries = new Promise<void>((resolve) => (this.ready = resolve))
  onmessage?: (event: { data: Answer }) => void
  terminate = vi.fn()
  constructor() {
    FakeWorker.all.push(this)
  }
  postMessage(question: Question) {
    this.asked.push(question)
    if ('dictionaries' in question) return this.ready()
    void this.dictionaries.then(() => {
      const data = this.answer(question)
      if (data && !this.terminate.mock.calls.length) this.onmessage?.({ data })
    })
  }
  private answer(question: Question): Answer | undefined {
    if (FakeWorker.broken) return { error: 'Could not load a dictionary' }
    if ('words' in question)
      return { words: question.words, wrong: question.words.filter((word) => word.includes('z')) }
    if ('correct' in question)
      return { correct: question.correct, suggestions: [question.correct.replaceAll('z', 's')] }
  }
}
beforeEach(() => {
  Object.assign(FakeWorker, { all: [], broken: false })
  vi.stubGlobal('Worker', FakeWorker)
  vi.stubGlobal('fetch', async () => Response.json({ words: [] }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const session = { trusted: false } as Session
const checker = (...languages: string[]) =>
  new SpellChecker(['en', ...languages], new OwnWords(session), new OwnDictionaries(session))
const settle = () => new Promise((resolve) => setTimeout(resolve))

it('asks for each word once, all in one message, and tells when some are wrong', async () => {
  const spelling = checker()
  const updated = vi.fn()
  spelling.watch(updated)
  expect(['rose', 'roze', 'rose'].map((word) => spelling.isRight(word))).toEqual(Array(3).fill(undefined))
  await settle()
  expect(updated).toHaveBeenCalledOnce()
  expect(['rose', 'roze'].map((word) => spelling.isRight(word))).toEqual([true, false])
  await settle()
  expect(FakeWorker.all).toHaveLength(1)
  expect(FakeWorker.all[0].asked).toHaveLength(2)
  expect(FakeWorker.all[0].asked).toEqual(
    expect.arrayContaining([{ dictionaries: ['en'] }, { words: ['rose', 'roze'] }]),
  )
  spelling.close()
  expect(FakeWorker.all[0].terminate).toHaveBeenCalled()
})

it('takes an own word for right at once', async () => {
  const spelling = checker()
  spelling.isRight('roze')
  await settle()
  const updated = vi.fn()
  spelling.watch(updated)
  spelling.own.add('roze')
  expect(updated).toHaveBeenCalled()
  expect(spelling.isRight('roze')).toBe(true)
  spelling.own.remove('roze')
  expect(spelling.isRight('roze')).toBe(false)
  spelling.close()
})

it('remembers corrections, also when two ask at the same time', async () => {
  const spelling = checker()
  expect(spelling.suggested('roze')).toBeUndefined()
  expect(await Promise.all([spelling.suggest('roze'), spelling.suggest('roze')])).toEqual([
    ['rose'],
    ['rose'],
  ])
  expect(spelling.suggested('roze')).toEqual(['rose'])
  expect(FakeWorker.all[0].asked).toHaveLength(2)
  spelling.close()
})

it('waits before it tries a dictionary again that could not be loaded', async () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  FakeWorker.broken = true
  const spelling = checker()
  expect(await spelling.suggest('roze')).toEqual([])
  expect(spelling.isRight('roze')).toBeUndefined()
  expect(FakeWorker.all).toHaveLength(1)
  FakeWorker.broken = false
  vi.advanceTimersByTime(31_000)
  expect(spelling.isRight('roze')).toBeUndefined()
  await settle()
  expect(spelling.isRight('roze')).toBe(false)
  spelling.close()
})

it('gives the worker the files of an uploaded dictionary, and waits when they are out of reach', async () => {
  const files = { rules: 'SET UTF-8', words: '1\nroza' }
  vi.stubGlobal('fetch', async (path: string) =>
    path === '/api/dictionaries/polish' ? Response.json(files) : Promise.reject(new TypeError('offline')),
  )
  const spelling = checker('polish')
  spelling.isRight('rose')
  await vi.waitFor(() => expect(FakeWorker.all[0].asked).toContainEqual({ dictionaries: ['en', files] }))
  spelling.close()

  const offline = checker('german')
  // Without German, all of its words would look wrong.
  expect(await offline.suggest('Rose')).toEqual([])
  expect(FakeWorker.all[1].terminate).toHaveBeenCalled()
  offline.close()
})
