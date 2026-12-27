import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, transcribe, type Entry } from '../api'
import type { Patch } from '../markdown/passages'
import type { Session } from '../session/session'
import { namespace } from '../sync/storage'
import { session } from '../sync/testing'
import type { Vault } from '../sync/types'
import { placeIn } from './placing'
import { pieces, type Piece } from './sound'
import type { Takes } from './takes'
import { recordedAt, recordingName, VoiceNotes } from './voiceNotes'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  transcribe: vi.fn(),
}))
vi.mock('./sound', async (original) => ({
  ...(await original<typeof import('./sound')>()),
  finished: async (blob: Blob) => ({ blob, ext: 'm4a', seconds: 28.4 }),
  pieces: vi.fn(),
}))

/** Records what a test gives it. */
const recorders: FakeRecorder[] = []
let refusal: Error | undefined
class FakeRecorder {
  phase = 'starting'
  type = 'audio/mp4'
  silent = false
  private index = 0
  constructor(
    private readonly id: string,
    private readonly takes: Takes,
    _: number,
    private readonly events: { changed: () => void; ended: (reason?: string) => void },
  ) {
    recorders.push(this)
  }
  async start() {
    if (refusal) throw refusal
    this.phase = 'recording'
    this.events.changed()
  }
  give = (text: string) => this.takes.append(this.id, this.index++, new TextEncoder().encode(text).buffer)
  save = vi.fn()
  seconds = () => this.index
  level = () => 0
  pause() {}
  resume() {}
  stop(reason?: string) {
    const { phase } = this
    this.phase = 'ended'
    // Without a microphone there is nothing to end.
    if (phase === 'recording') queueMicrotask(() => this.events.ended(reason))
  }
}
const microphoneBusy = vi.fn(() => false)
vi.mock('./recorder', () => ({
  microphoneBusy: () => microphoneBusy(),
  otherRecording: 'Another one.',
  Recorder: class {
    constructor(...args: ConstructorParameters<typeof FakeRecorder>) {
      return new FakeRecorder(...args)
    }
  },
}))

const until = (check: () => void) => vi.waitFor(check, { interval: 5 })
/** The recorder goes only once its sound is a file and is no longer kept on the device. */
const closed = (voice: VoiceNotes) => until(() => expect(voice.snapshot().recording).toBeUndefined())
const speech = vi.mocked(transcribe)
const running: (() => void)[] = []

const note = (id: string): Entry => ({ id, kind: 'note', revision: 1, size: 1, hash: id, path: `${id}.md` })
const piece = (until: number, last = until === Infinity): Piece => ({
  file: new File(['x'], 'audio.m4a'),
  until,
  last,
  progress: last ? 1 : 0.5,
})

/** A workspace with a vault in memory, as the app around the recordings. */
class World {
  notes = new Map([['Note', 'One.\n\nTwo.']])
  /** Notes that can't be changed at the moment. */
  closed = new Set<string>()
  told: { message: string; undo?: () => void }[] = []
  transcribes = true
  /** Whether some notes are not on this device. */
  partial = false
  /** Called when a note has just been changed. */
  added?: () => void
  vault = {
    entries: [note('Note')],
    online: true,
    loading: false,
    expired: false,
    upload: vi.fn(async (file: File) => {
      const entry: Entry = { ...note(file.name), kind: 'asset', path: `assets/${file.name}` }
      this.vault.entries = [...this.vault.entries, entry]
      this.voices.forEach((voice) => this.update(voice))
      return entry
    }),
    assetURL: async (id: string) => `/api/assets/${id}`,
    links: async (id: string) => ({
      hits: [...this.notes]
        .filter(([, text]) => text.includes(id.replace('.m4a', '')))
        .map(([id]) => ({ id })),
      partial: this.partial,
    }),
  }
  private voices: VoiceNotes[] = []
  constructor(readonly session: Session) {}

  update(voice: VoiceNotes) {
    voice.update({
      session: this.session,
      vault: { ...this.vault } as unknown as Vault,
      transcribes: this.transcribes,
      add: async (id, make) => {
        if (this.closed.has(id)) throw new Error('The note waits for the server.')
        const text = this.notes.get(id)
        const patch: Patch | undefined = text === undefined ? undefined : make({ text, path: `${id}.md` })
        if (!patch) return false
        this.notes.set(id, text!.slice(0, patch.from) + patch.replacement + text!.slice(patch.to))
        this.added?.()
        return true
      },
      notify: (message, undo) => void this.told.push({ message, undo }),
    })
  }
  open() {
    const voice = new VoiceNotes()
    this.update(voice)
    this.voices.push(voice)
    running.push(voice.start())
    return voice
  }
  get text() {
    return this.notes.get('Note')
  }
  get asset() {
    return this.vault.entries.find(({ kind }) => kind === 'asset')!.id
  }
}

let count = 0
const world = (trusted = true) => new World(session(`voice-${++count}`, trusted))
const start = placeIn('One.\n\nTwo.', 4)

async function record(voice: VoiceNotes, sound = 'sound') {
  await voice.record('Note', start)
  await recorders.at(-1)!.give(sound)
}
const link = /\[Dictated 0:28\]\(assets\/Recording%20[\d-]+%20[\d.]+\.m4a\)/
const player = /!\[Recording [\d-]+ [\d.]+\]\(assets\/Recording%20[\d-]+%20[\d.]+\.m4a\)/

const { locks } = navigator
beforeEach(() => {
  refusal = undefined
  vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout }))
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('navigator', { onLine: true, locks })
  speech.mockReset().mockResolvedValue('Hello.')
  vi.mocked(pieces)
    .mockReset()
    .mockImplementation(async function* () {
      yield piece(Infinity)
    })
  vi.stubGlobal('fetch', async () => new Response('sound'))
})
afterEach(() => {
  for (const stop of running.splice(0)) stop()
})

it('puts the words of a recording into the note, with a mark after them', async () => {
  const here = world()
  const voice = here.open()
  await record(voice)
  expect(voice.busy).toBe(true)
  expect(voice.snapshot().recording).toMatchObject({ note: 'Note', phase: 'recording' })
  voice.stop()
  await until(() => expect(here.text).toMatch(/Hello\./))
  expect(here.text).toMatch(new RegExp(`^One\\. Hello\\. ${link.source}\\n\\nTwo\\.$`))
  expect(await here.vault.upload.mock.calls[0][0].text()).toBe('sound')
  await closed(voice)
  await until(() => expect(voice.transcription(here.asset)).toBeUndefined())
  expect(voice.busy).toBe(false)
  expect(here.told).toEqual([])
})

it('adds a player without AI', async () => {
  const here = world()
  here.transcribes = false
  const voice = here.open()
  await record(voice)
  voice.stop()
  await until(() => expect(here.text).toMatch(player))
  await closed(voice)
  expect(voice.transcription(here.asset)).toBeUndefined()
  expect(speech).not.toHaveBeenCalled()
})

it('waits without a connection, and goes on with one', async () => {
  const here = world()
  here.vault.online = false
  const voice = here.open()
  await record(voice)
  voice.stop()
  await until(() => expect(here.text).toMatch(link))
  await until(() => expect(voice.transcription(here.asset)).toEqual({ state: 'waiting', offline: true }))
  expect(speech).not.toHaveBeenCalled()
  here.vault.online = true
  here.update(voice)
  window.dispatchEvent(new Event('online'))
  await until(() => expect(here.text).toContain('Hello.'))
})

it('tells what failed, and tries again only when asked', async () => {
  const here = world()
  const voice = here.open()
  speech.mockRejectedValue(new ApiError('The model is gone.', 502))
  await record(voice)
  voice.stop()
  await until(() =>
    expect(voice.transcription(here.asset)).toEqual({ state: 'failed', error: 'The model is gone.' }),
  )
  window.dispatchEvent(new Event('focus'))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(speech).toHaveBeenCalledOnce()
  // It is still there after a reload.
  running.splice(0).forEach((stop) => stop())
  const later = here.open()
  await until(() => expect(later.transcription(here.asset)?.state).toBe('failed'))
  speech.mockResolvedValue('Hello.')
  later.transcribe(here.asset, 'Note')
  await until(() => expect(here.text).toContain('Hello.'))
})

it('says that a recording has no words, and leaves the note as it is', async () => {
  const here = world()
  const voice = here.open()
  speech.mockResolvedValue('')
  await record(voice)
  voice.stop()
  const failed = { state: 'failed', error: 'No words were found in this recording.' }
  await until(() => expect(voice.transcription(here.asset)).toEqual(failed))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(voice.transcription(here.asset)).toEqual(failed)
  expect(here.text).toMatch(new RegExp(`^One\\. ${link.source}\\n\\nTwo\\.$`))
})

it('goes on by itself after a lost connection, with the pieces it has', async () => {
  const here = world()
  const voice = here.open()
  vi.mocked(pieces).mockImplementation(async function* (_blob, _format, from) {
    if (!from) yield piece(600)
    yield piece(Infinity)
  })
  speech.mockResolvedValueOnce('First part.').mockRejectedValueOnce(new TypeError('Failed to fetch'))
  speech.mockResolvedValueOnce('Second part.')
  await record(voice)
  voice.stop()
  await until(() => expect(speech).toHaveBeenCalledTimes(2))
  await until(() => expect(voice.transcription(here.asset)).toEqual({ state: 'waiting', offline: false }))
  window.dispatchEvent(new Event('online'))
  await until(() => expect(here.text).toContain('First part. Second part.'))
  expect(speech).toHaveBeenCalledTimes(3)
  expect(vi.mocked(pieces).mock.calls.at(-1)![2]).toBe(600)
})

it.each(['the same tab', 'another tab'])(
  'adds a link once, also when %s looks at it meanwhile',
  async (tab) => {
    const here = world()
    const voice = here.open()
    if (tab === 'another tab') here.open()
    await record(voice)
    here.added = () => {
      here.added = undefined
      // The device is slow to store that the link is there, and the work goes on.
      void locks.request(
        `${namespace(here.session)}:voice:list`,
        () => new Promise((resolve) => setTimeout(resolve, 60)),
      )
      window.dispatchEvent(new Event('focus'))
    }
    voice.stop()
    await until(() => expect(here.text).toContain('Hello.'))
    expect(here.text!.match(new RegExp(link, 'g'))).toHaveLength(1)
  },
)

it('leaves a recording alone that another tab has just made', async () => {
  const here = world()
  // A tab in the background has not heard of the new file yet when it wakes up.
  const asleep = new World(here.session)
  asleep.vault.online = here.vault.online = false
  const voice = here.open()
  await record(voice)
  voice.stop()
  await until(() => expect(voice.transcription(here.asset)?.state).toBe('waiting'))
  const other = asleep.open()
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(other.transcription(here.asset)?.state).toBe('waiting')
  here.vault.online = true
  here.update(voice)
  window.dispatchEvent(new Event('focus'))
  await until(() => expect(here.text).toContain('Hello.'))
})

it('forgets a recording whose file is gone for good', async () => {
  const here = world()
  const voice = here.open()
  speech.mockRejectedValue(new ApiError('The model is gone.', 502))
  await record(voice)
  voice.stop()
  await until(() => expect(voice.transcription(here.asset)?.state).toBe('failed'))
  await closed(voice)
  const { asset } = here
  running.splice(0).forEach((stop) => stop())
  const later = new World(here.session).open()
  await until(() => expect(later.transcription(asset)?.state).toBe('failed'))
  await new Promise((resolve) => setTimeout(resolve, 30))
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
  window.dispatchEvent(new Event('focus'))
  await until(() => expect(later.transcription(asset)).toBeUndefined())
  now.mockRestore()
})

it('keeps the words until the note can take them', async () => {
  const here = world()
  const voice = here.open()
  speech.mockImplementation(async () => {
    here.closed.add('Note')
    return 'Hello.'
  })
  await record(voice)
  voice.stop()
  await until(() => expect(here.closed.size).toBe(1))
  await until(() => expect(voice.transcription(here.asset)?.state).toBe('running'))
  expect(here.text).not.toContain('Hello.')
  here.notes.set('Note', `New.\n\n${here.text}\n\nEnd.`)
  here.closed.clear()
  await new Promise((resolve) => setTimeout(resolve, 20))
  window.dispatchEvent(new Event('focus'))
  await until(() =>
    expect(here.text).toMatch(new RegExp(`^New\\.\\n\\nOne\\. Hello\\. ${link.source}\\n\\nTwo`)),
  )
  expect(speech).toHaveBeenCalledOnce()
})

it('finds a recording that moved to another note', async () => {
  const here = world()
  const voice = here.open()
  let finish!: (words: string) => void
  speech.mockReturnValue(new Promise((resolve) => (finish = resolve)))
  await record(voice)
  voice.stop()
  await until(() => expect(speech).toHaveBeenCalled())
  here.vault.entries.push(note('Other'))
  here.notes.set('Other', `![](${encodeURI(`assets/${here.asset}`)})`)
  here.vault.links = async () => ({ hits: [note('Other')], partial: false })
  here.notes.set('Note', 'One.')
  here.update(voice)
  finish('Hello.')
  await until(() => expect(here.notes.get('Other')).toContain('Hello.'))
  expect(here.text).toBe('One.')
})

it('waits while the note of a recording may be one that is not on this device', async () => {
  const here = world()
  const voice = here.open()
  speech.mockImplementation(async () => {
    here.partial = true
    here.notes.set('Note', 'All new.')
    return 'Hello.'
  })
  await record(voice)
  const links = vi.spyOn(here.vault, 'links')
  here.update(voice)
  voice.stop()
  await until(() => expect(links).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(here.told).toEqual([])
  here.partial = false
  window.dispatchEvent(new Event('focus'))
  await until(() => expect(voice.transcription(here.asset)).toEqual({ state: 'ready', words: 'Hello.' }))
  expect(speech).toHaveBeenCalledOnce()
})

it('offers the words of a recording that is in no note', async () => {
  const here = world()
  const voice = here.open()
  let finish!: (words: string) => void
  speech.mockReturnValue(new Promise((resolve) => (finish = resolve)))
  await record(voice)
  voice.stop()
  await until(() => expect(speech).toHaveBeenCalled())
  here.notes.set('Note', 'All new.')
  finish('Hello.')
  await until(() => expect(voice.transcription(here.asset)).toEqual({ state: 'ready', words: 'Hello.' }))
  expect(here.text).toBe('All new.')
  expect(here.told.map(({ message }) => message)).toEqual([
    expect.stringMatching(/^The recording is no longer in a note\. Its text waits in Recording/),
  ])
  voice.dismiss(here.asset)
  await until(() => expect(voice.transcription(here.asset)).toBeUndefined())
})

it('stops a transcription that the owner does not want', async () => {
  const here = world()
  const voice = here.open()
  speech.mockImplementation(
    (_file, signal) =>
      new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason as Error))),
  )
  await record(voice)
  voice.stop()
  await until(() => expect(voice.transcription(here.asset)?.state).toBe('running'))
  await until(() => expect(speech).toHaveBeenCalled())
  voice.dismiss(here.asset)
  await until(() => expect(voice.transcription(here.asset)).toBeUndefined())
  expect(here.text).toMatch(link)
  expect(here.text).not.toContain('Hello')
})

it('saves what a page left behind that broke off', async () => {
  const here = world()
  const first = here.open()
  await record(first, 'before the crash')
  // The browser frees the locks of a page that is gone. The fake has to do it here.
  vi.stubGlobal('navigator', { onLine: true })
  const second = here.open()
  await until(() => expect(here.text).toMatch(link))
  await until(() => expect(here.told).toHaveLength(1))
  expect(here.told[0].message).toBe('A recording that broke off is saved in its note.')
  expect(await here.vault.upload.mock.calls[0][0].text()).toBe('before the crash')
  expect(second.snapshot().recording).toBeUndefined()
})

it('saves what broke off beside its note, also when the files of the vault take a while to open', async () => {
  const here = world()
  const first = here.open()
  await record(first, 'before the crash')
  vi.stubGlobal('navigator', { onLine: true })
  const files = here.vault.entries.map((entry) => ({ ...entry, path: `Folder/${entry.path}` }))
  Object.assign(here.vault, { entries: [], loading: true })
  const second = here.open()
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(here.vault.upload).not.toHaveBeenCalled()
  Object.assign(here.vault, { entries: files, loading: false })
  here.update(second)
  await until(() => expect(here.vault.upload).toHaveBeenCalledWith(expect.any(File), 'Folder/assets'))
  await until(() => expect(here.told).toHaveLength(1))
  expect(here.told[0].message).toBe('A recording that broke off is saved in its note.')
})

it('keeps the sound when it can’t be saved, and tries again', async () => {
  const here = world()
  const voice = here.open()
  here.vault.upload.mockRejectedValueOnce(new Error('Nothing works today.'))
  await record(voice)
  voice.stop()
  await until(() =>
    expect(voice.snapshot().recording).toMatchObject({
      phase: 'failed',
      kept: true,
      error: 'Nothing works today.',
    }),
  )
  expect(voice.busy).toBe(true)
  expect(await (await voice.download())!.blob.text()).toBe('sound')
  voice.retry()
  await until(() => expect(here.text).toMatch(link))
  await closed(voice)
})

it('saves what there is when the microphone goes away, and says so', async () => {
  const here = world()
  const voice = here.open()
  await record(voice)
  recorders.at(-1)!.stop('The microphone was turned off.')
  await until(() => expect(here.told).toHaveLength(1))
  expect(here.text).toMatch(link)
  expect(here.told[0].message).toBe(
    'The microphone was turned off. What was recorded until then is in the note.',
  )
})

it('does not try again while a dictation has the microphone', async () => {
  const here = world()
  const voice = here.open()
  refusal = new Error('No microphone.')
  await voice.record('Note', start)
  refusal = undefined
  microphoneBusy.mockReturnValueOnce(true)
  voice.retry()
  expect(here.told).toMatchObject([{ message: 'Another one.' }])
  expect(voice.snapshot().recording?.phase).toBe('failed')
  voice.retry()
  await until(() => expect(voice.snapshot().recording?.phase).toBe('recording'))
})

it('takes a file instead when it can’t record', async () => {
  const here = world()
  const voice = here.open()
  refusal = new Error('There is no microphone.')
  await voice.record('Note', start)
  expect(voice.snapshot().recording).toMatchObject({ phase: 'failed', error: 'There is no microphone.' })
  expect(voice.busy).toBe(false)
  await voice.use(new File(['x'], 'Notes.txt'))
  expect(voice.snapshot().recording?.error).toMatch(/^Choose an MP3/)
  await voice.use(new File(['x'], 'New Recording 7.m4a'))
  await until(() => expect(here.text).toContain('[Dictated](assets/New%20Recording%207.m4a)'))
  await until(() => expect(here.text).toContain('Hello.'))
})

it('throws a recording away, and brings it back', async () => {
  const here = world()
  const voice = here.open()
  await record(voice)
  voice.cancel()
  expect(voice.snapshot().recording).toBeUndefined()
  expect(here.told[0].message).toBe('Recording discarded')
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(here.vault.upload).not.toHaveBeenCalled()
  here.told[0].undo!()
  await until(() => expect(here.text).toMatch(link))
})

it('brings the recorder back when a recording that was thrown away can’t be saved', async () => {
  const here = world()
  const voice = here.open()
  await record(voice)
  voice.cancel()
  here.vault.upload.mockRejectedValueOnce(new Error('Nothing works today.'))
  here.told[0].undo!()
  await until(() =>
    expect(voice.snapshot().recording).toMatchObject({
      note: 'Note',
      phase: 'failed',
      kept: true,
      error: 'Nothing works today.',
    }),
  )
  expect(await (await voice.download())!.blob.text()).toBe('sound')
  voice.retry()
  await until(() => expect(here.text).toMatch(link))
  await closed(voice)
})

it('tells of a recording that can’t be saved while another one is made', async () => {
  const here = world()
  const voice = here.open()
  await record(voice)
  voice.cancel()
  await record(voice, 'second')
  here.vault.upload.mockRejectedValueOnce(new Error('Nothing works today.'))
  here.told[0].undo!()
  await until(() => expect(here.told).toHaveLength(2))
  expect(here.told[1].message).toMatch(/^A recording could not be saved: Nothing works today\. It stays/)
  expect(voice.snapshot().recording).toMatchObject({ phase: 'recording' })
  // The second one is saved, and nothing shows that the first one still waits.
  voice.stop()
  await until(() => expect(here.text).toMatch(link))
  await closed(voice)
  expect(await voice.unsaved()).toBe(true)
})

it('knows of no recording once all are files', async () => {
  const here = world()
  const voice = here.open()
  expect(await voice.unsaved()).toBe(false)
  await record(voice)
  expect(await voice.unsaved()).toBe(true)
  voice.stop()
  await until(() => expect(here.text).toMatch(link))
  await closed(voice)
  expect(await voice.unsaved()).toBe(false)
})

it('shows what a page left behind when that can’t be saved', async () => {
  const here = world()
  const first = here.open()
  await record(first, 'before the crash')
  vi.stubGlobal('navigator', { onLine: true })
  here.vault.upload.mockRejectedValueOnce(new Error('Nothing works today.'))
  const second = here.open()
  await until(() => expect(second.snapshot().recording).toMatchObject({ phase: 'failed', kept: true }))
  expect(here.told).toEqual([])
  second.retry()
  await until(() => expect(here.text).toMatch(link))
})

it('works on a device that is not trusted, without a trace', async () => {
  const here = world(false)
  const voice = here.open()
  await record(voice)
  voice.stop()
  await until(() => expect(here.text).toContain('Hello.'))
  expect((await indexedDB.databases()).map(({ name }) => name).join()).not.toContain(here.session.vaultId)
})

it('asks before the page closes until the recording is a file', async () => {
  const here = world(false)
  const voice = here.open()
  const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(asks()).toBe(false)
  await record(voice)
  expect(asks()).toBe(true)
  let saved!: () => void
  const upload = here.vault.upload.getMockImplementation()!
  here.vault.upload.mockImplementation(async (file) => {
    await new Promise<void>((resolve) => (saved = resolve))
    return upload(file)
  })
  voice.stop()
  await until(() => expect(here.vault.upload).toHaveBeenCalled())
  expect(asks()).toBe(true)
  saved()
  await closed(voice)
  expect(asks()).toBe(false)
})

it('has names that a file can have', () => {
  const at = new Date(2026, 0, 2, 9, 5)
  const name = recordingName(at)
  expect(name).toBe('Recording 2026-01-02 09.05')
  expect(recordedAt(`${name}.m4a`)).toBe(
    at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
  )
  expect(recordedAt('My talk.m4a')).toBe('My talk')
})
