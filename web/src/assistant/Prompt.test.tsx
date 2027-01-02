// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { act, createRef, useSyncExternalStore } from 'react'
import { expect, it, vi } from 'vitest'
import { getChat, getChats, getRuns, type ChatInfo, type ServerInfo } from '../api'
import { lightInChat, partMarks } from '../editor/parts/partMarks'
import type { Quoted } from '../markdown/passages'
import { render } from '../ui/testingDom'
import { Composer } from './Composer'
import { contextFiles, sharedBy } from './message/context'
import { file, note, workspace } from './testing'
import { paste, press, typeInto } from './field/testingField'
import { microphone } from '../voice/testing'

vi.mock('../api', async (original) => ({
  ...(await original<object>()),
  transcribe: vi.fn(async () => 'two words'),
  getChats: vi.fn(async () => ({ chats: [] })),
  getChat: vi.fn(),
  getRuns: vi.fn(async () => []),
}))
vi.mock('../voice/recorder', () => import('../voice/testing'))
vi.mock('../voice/sound', () => ({
  finished: async (blob: Blob) => ({ blob, ext: 'm4a', seconds: 3 }),
  async *pieces(blob: Blob) {
    yield { file: blob, until: Infinity, last: true, progress: 1 }
  },
}))

const input = createRef<HTMLElement>()
const insertPart = createRef<(part: Quoted) => void>()

/** The prompt of a page. `saved` has the texts of the skills by path. */
async function prompt(saved: Record<string, string> = {}, servers: ServerInfo[] = [], text = 'hello world') {
  const doc = note(text)
  const entries = [doc, file('Plan.md'), file('Trip.md'), ...Object.keys(saved).map((path) => file(path))]
  const { options, book, vault, editor } = workspace(doc, entries)
  options.session.ai.servers = servers
  const read = async (id: string) => ({ ...doc, ...file(id), text: saved[id] })
  Object.assign(vault, { read })
  const submit = vi.spyOn(book, 'send').mockResolvedValue()
  book.follow(doc)
  function Chat() {
    const page = useSyncExternalStore(book.subscribe, () => book.get(doc.id))
    return (
      <Composer
        {...{ book, page, doc, options, input }}
        insertPart={insertPart}
        expanded={false}
        expand={vi.fn()}
        minimize={vi.fn()}
        close={vi.fn()}
      />
    )
  }
  const shown = await render(<Chat />)
  await act(async () => input.current!.focus())
  return {
    ...shown,
    book,
    editor,
    submit,
    shared: () => {
      const { text } = book.get(doc.id).drafts.prompt
      return sharedBy(text, contextFiles(options.vault.entries, doc.id, options.session.ai.servers))
    },
    options,
    /** Takes the chat off the page and brings it back, as when it moves to the side. */
    async reopen(between: () => void) {
      await shown.update(null)
      between()
      await shown.update(<Chat />)
      await act(async () => input.current!.focus())
    },
    draft: () => book.get(doc.id).drafts.prompt,
    offered: () => [...shown.host.querySelectorAll('[role="option"] > span')].map((o) => o.textContent),
    type: (text: string) => typeInto(input.current!, text),
    field: () => input.current!.textContent,
    lines: () => [...input.current!.querySelectorAll('.cm-line')].map((line) => line.textContent),
    /** Presses "Chat" for something on the page. */
    point: (part: Partial<Quoted>) =>
      act(async () => insertPart.current!({ from: 0, to: 0, quote: '', ...part })),
    row: () => [...shown.host.querySelectorAll('.ai-prompt .ai-attachment')].map((one) => one.textContent),
    /** The blank that is selected, or null. */
    blank: () => {
      const { doc, selection } = EditorView.findFromDOM(input.current!)!.state
      return /^\{\{(.*)\}\}$/.exec(doc.sliceString(selection.main.from, selection.main.to))?.[1] ?? null
    },
    press,
  }
}

it('names a file that is chosen after an "@" and sends it along', async () => {
  const { type, press, offered, draft, submit, shared } = await prompt()
  await type('Compare @pl')
  expect(offered()).toEqual(['Plan'])
  await press('Enter')
  expect(draft().text).toBe('Compare @Plan.md ')
  expect(submit).not.toHaveBeenCalled()
  await press('Enter')
  expect(submit).toHaveBeenCalled()
  expect(shared()).toEqual({
    autoIds: ['Plan.md'],
    linkIds: [],
    servers: [],
    skills: [],
  })
})

it('offers the notes that were open last behind an "@", with their folder', async () => {
  const { host, type, offered, options } = await prompt({ 'Trips/Oslo.md': '' })
  options.vault.entries.unshift(file('Trips/a map.png', { kind: 'asset' }))
  options.recentNotes.unshift(options.recentNotes.pop()!)
  await type('@')
  expect(offered()).toEqual(['Oslo', 'Plan', 'Trip', 'a map.png'])
  expect([...host.querySelectorAll('[role="option"] > small')].map((o) => o.textContent)).toEqual([
    'Trips',
    'Trips',
  ])
})

it('names a folder, and goes on with what is in it while its path is typed', async () => {
  const { host, type, press, offered, draft, options, shared, row } = await prompt({ 'Trips/Oslo.md': '' })
  options.vault.entries.push(file('Trips', { kind: 'folder' }))
  await type('Save it in @trips')
  expect(offered()).toEqual(['Trips', 'Oslo'])
  await press('Enter')
  expect(draft().text).toBe('Save it in @Trips/ ')
  expect(row()).toEqual(['Trips'])
  expect(host.querySelector('.ai-mention')!.textContent).toBe('@Trips')
  expect(shared()).toEqual({ autoIds: ['Trips'], linkIds: [], servers: [], skills: [] })

  await type('or @Trips/')
  expect(offered()).toEqual(['Trips', 'Oslo'])
  await press('ArrowDown')
  await press('Enter')
  expect(draft().text).toBe('Save it in @Trips/ or @Trips/Oslo.md ')
})

it('names an MCP server for one message only', async () => {
  const servers = ['Tracker', 'Plants'].map((name) => ({ name, host: name + '.example' }))
  const { host, type, press, offered, draft, submit, shared } = await prompt({}, servers)
  await type('Ask @pl')
  expect(offered()).toEqual(['Plants', 'Plan'])
  await press('Enter')
  await type('and @tracker, not `@Tracker` or @Tracker.md')
  expect(draft().text).toBe('Ask @Plants and @tracker, not `@Tracker` or @Tracker.md')
  expect([...host.querySelectorAll('.ai-server')].map((s) => s.textContent)).toEqual(['@Plants', '@tracker'])
  await press('Enter')
  const sent = { autoIds: [], linkIds: [], servers: ['Plants', 'Tracker'], skills: [] }
  expect(submit).toHaveBeenCalled()
  expect(shared()).toEqual(sent)
})

it('sends a prompt with an "@" that names nothing', async () => {
  const { type, press, submit } = await prompt()
  await type('Write to me@home or @nobody')
  await press('Enter')
  expect(submit).toHaveBeenCalled()
})

it('starts a line with Shift+Enter, and with Enter in a code block', async () => {
  const { type, press, draft, submit } = await prompt()
  await type('one')
  await press('Enter', { shiftKey: true })
  await type('```code')
  await press('Enter')
  await type('more')
  expect(draft().text).toBe('one\n\n```\ncode\nmore\n```\n\n')
  expect(submit).not.toHaveBeenCalled()
  await press('Enter', { ctrlKey: true })
  expect(submit).toHaveBeenCalled()
})

it('formats the message while it is typed, as a note does', async () => {
  const { host, type, press, draft, lines, submit } = await prompt()
  const line = () => press('Enter', { shiftKey: true })
  await type('Buy:')
  await line()
  await type('-')
  expect(lines()).toEqual(['Buy:', '-'])
  await type(' milk')
  await line()
  await type('**good** `bread`')
  await press('Tab')
  expect(draft().text).toBe('Buy:\n\n- milk\n  - **good** `bread`')
  expect(lines().at(-1)).toContain('good bread')
  expect(host.querySelectorAll('.ai-input .folio-bullet')).toHaveLength(2)
  await press('Tab', { shiftKey: true })
  await line()
  await line()
  await type('Thanks')
  expect(draft().text).toBe('Buy:\n\n- milk\n- **good** `bread`\n\nThanks')
  expect(submit).not.toHaveBeenCalled()
  await press('Enter')
  expect(submit).toHaveBeenCalledOnce()
})

it('brings the plain symbols back with Backspace', async () => {
  const { type, press, draft, field } = await prompt()
  await type('# ')
  expect(draft().text).toBe('# ')
  await press('Backspace')
  await type('1 is the best')
  expect(field()).toBe('# 1 is the best')
  expect(draft().text).toBe('\\# 1 is the best')
})

it('chooses the language of code with Enter, and indents only there and in lists with Tab', async () => {
  const { type, press, draft } = await prompt()
  const tab = async () => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    await act(async () => void document.activeElement!.dispatchEvent(event))
    return event.defaultPrevented
  }
  await type('See')
  expect(await tab()).toBe(false)
  await press('Enter', { shiftKey: true })
  await type('```python')
  await press('Enter')
  await type('if a:')
  await press('Enter')
  await type('b')
  expect(draft().text).toBe('See\n\n```python\nif a:\n  b\n```\n\n')
  expect(await tab()).toBe(true)
  expect(draft().text).not.toContain('\n  b\n')
})

it('chooses a model with the keyboard and keeps the prompt', async () => {
  const { type, press, draft, offered } = await prompt()
  await type('Hello ')
  await type('/')
  await type('model')
  await press('Enter')
  expect(offered()).toEqual(['server', 'other', 'fast'])
  await press('ArrowDown')
  await press('Enter')
  expect(draft()).toMatchObject({ text: 'Hello ', model: 'other' })
  expect(offered()).toEqual([])
})

it('can still undo after the chat was moved while a quoted passage changed its place', async () => {
  const { type, press, draft, book, ...chat } = await prompt()
  act(() => book.prompt('page', { passages: [{ id: 1, from: 6, to: 11, quote: 'world' }] }))
  await type('first')
  await press('Enter', { shiftKey: true })
  await type('second')
  await chat.reopen(() => book.follow(note('Oh, hello world')))
  expect(draft()).toMatchObject({ text: 'first\nsecond', passages: [{ from: 10 }] })
  await press('z', { ctrlKey: true })
  expect(draft().text).not.toContain('second')
  expect(draft().text).toContain('first')
})

it('finds a command in the prompt field after a "/" and gives the prompt back', async () => {
  const { type, press, draft, offered, field } = await prompt()
  await type('Hello ')
  await type('/')
  expect(offered()).toContain('From vault')
  await type('mod')
  expect(offered()).toEqual(['Model'])
  expect(field()).toBe('/mod')
  expect(draft().text).toBe('Hello ')
  await press('Enter')
  await type('oth')
  await press('Enter')
  expect(draft()).toMatchObject({ text: 'Hello ', model: 'other' })
  expect(field()).toBe('Hello ')
})

it('takes a "/" inside a word as text', async () => {
  const { type, draft, offered } = await prompt()
  await type('and')
  await type('/')
  expect(draft().text).toBe('and/')
  expect(offered()).toEqual([])
})

const mail = '---\ndescription: Short and kind\n---\n\nReply clearly.\n'

it('inserts a skill pill after "/", sends it in skills, and allows trailing words', async () => {
  const { type, press, offered, host, draft, submit, shared } = await prompt({
    'Skills/Mail.md': mail,
  })
  await type('Please. ')
  await type('/')
  expect(offered().slice(-2)).toEqual(['New chat', 'Mail'])
  await type('mail')
  expect(offered()).toEqual(['Mail'])
  expect(host.querySelector('[role="option"] small')!.textContent).toBe('Short and kind')
  await press('Enter')
  expect(draft().text).toBe('Please. /Mail ')
  expect(host.querySelector('.ai-mention')!.textContent).toBe('/Mail')
  await type('to Ann about @Plan.md')
  await press('Enter')
  expect(submit).toHaveBeenCalled()
  expect(shared()).toEqual({
    autoIds: ['Plan.md'],
    linkIds: [],
    servers: [],
    skills: ['Mail'],
  })
})

it('undoes an inserted skill in one step', async () => {
  const { type, press, draft } = await prompt({ 'Skills/Mail.md': mail })
  await type('Please. ')
  await type('/')
  await type('mail')
  await press('Enter')
  expect(draft().text).toBe('Please. /Mail ')
  await press('z', { ctrlKey: true })
  expect(draft().text).toBe('Please. ')
})

it('sends a message with only a skill pill', async () => {
  const { type, press, submit, shared } = await prompt({ 'Skills/Mail.md': mail })
  await type('/')
  await type('mail')
  await press('Enter')
  await press('Enter')
  expect(submit).toHaveBeenCalled()
  expect(shared().skills).toEqual(['Mail'])
})

it('prefers a command to a skill with the same name', async () => {
  const { type, press, offered, draft } = await prompt({ 'Skills/Model.md': 'Which model is this?' })
  await type('/')
  await type('model')
  expect(offered()).toEqual(['Model', 'Model'])
  await press('Enter')
  expect(offered()).toEqual(['server', 'other', 'fast'])
  await press('Escape')
  await type('/')
  await type('model')
  await press('ArrowDown')
  await press('Enter')
  expect(draft().text).toBe('/Model ')
})

it('has no /skills command wrapper when none is saved', async () => {
  const { type, offered } = await prompt()
  await type('/')
  expect(offered()).toEqual(['From vault', 'From device', 'Model', 'Effort', 'New chat'])
  await type('skills')
  expect(offered()).toEqual([])
})

it('matches command aliases without showing them as separate menu items', async () => {
  const { book, host, type, press, offered } = await prompt()
  await type('/')
  expect(offered()).toEqual(['From vault', 'From device', 'Model', 'Effort', 'New chat'])
  await type('file')
  expect(offered()).toEqual(['From device'])
  const chooser = host.querySelector<HTMLInputElement>('[type=file][multiple]')!
  const click = vi.spyOn(chooser, 'click').mockImplementation(() => {})
  await press('Enter')
  expect(click).toHaveBeenCalledOnce()

  await type('/thinking')
  expect(offered()).toEqual(['Effort'])
  await press('Enter')
  expect(offered()).toEqual(['Default', 'low'])
  await press('Escape')

  await act(async () => book.set('page', { conversationId: 'c' }))
  await type('/clear')
  expect(offered()).toEqual(['New chat'])
  await press('Enter')
  expect(book.get('page').conversationId).not.toBe('c')
})

it('takes the next message while an answer is on its way', async () => {
  const { book, host, type, press, draft, offered, button, submit } = await prompt()
  const hint = () => host.querySelector('.cm-placeholder')?.textContent
  expect(hint()).toBe('Work with Page')
  const controller = new AbortController()
  const user = { id: 'r-user', author: 'user' as const, text: 'One', at: '' }
  await act(async () =>
    book.set('page', { conversationId: 'c', running: [{ ai: true, conversationId: 'c', user, controller }] }),
  )
  expect(hint()).toBe('Next message')
  expect(button('Send after this answer')).toBeUndefined()
  await type('two')
  expect(draft().text).toBe('two')
  expect(button('Stop')).toBeUndefined()
  await act(async () => button('Send after this answer').click())
  expect(submit).toHaveBeenCalledWith('page')
  await act(async () => book.prompt('page', { text: '' }))
  await type('/new')
  expect(offered()).toContain('New chat')
  await press('Enter')
  expect(book.get('page').conversationId).not.toBe('c')
  await act(async () => book.selectChat('page', 'c'))
  await act(async () => button('Stop').click())
  expect(controller.signal.aborted).toBe(true)
})

it('puts what is said at the cursor, or sends it at once', async () => {
  const { type, draft, submit, options, button, ...chat } = await prompt()
  expect(button('Dictate')).toBeUndefined()
  options.session.ai.voiceModel = 'speech'
  await chat.reopen(() => {})
  await type('Write')
  const talk = async (end: string) => {
    await act(async () => button('Dictate').click())
    await act(() => microphone.recorder.give('sound'))
    await act(async () => button(end).click())
  }
  await talk('Stop dictation')
  await vi.waitFor(() => expect(draft().text).toBe('Write two words'))
  await type(', and')
  await talk('Discard dictation')
  expect(draft().text).toBe('Write two words, and')
  expect(submit).not.toHaveBeenCalled()
  await talk('Send to AI')
  await vi.waitFor(() => expect(submit).toHaveBeenCalled())
  expect(draft().text).toBe('Write two words, and two words')
})

it('waits for the microphone when Enter is pressed', async () => {
  const { book, options, button, press, submit, ...chat } = await prompt()
  options.session.ai.voiceModel = 'speech'
  await chat.reopen(() => {})
  microphone.permission = new Promise(() => {})
  await act(async () => button('Dictate').click())
  microphone.permission = undefined
  await act(async () => input.current!.focus())
  await press('Enter')
  expect(book.dictation.at('page')?.phase).toBe('starting')
  expect(submit).not.toHaveBeenCalled()
})

it('leaves the keyboard of a phone closed after what is said', async () => {
  const { draft, submit, options, button, ...chat } = await prompt()
  options.session.ai.voiceModel = 'speech'
  await chat.reopen(() => {})
  const media = vi.spyOn(window, 'matchMedia')
  media.mockReturnValue({ matches: true, addEventListener() {}, removeEventListener() {} } as never)
  const writes = () => input.current!.contains(document.activeElement)
  await act(async () => button('Dictate').click())
  await act(() => microphone.recorder.give('sound'))
  await act(async () => button('Stop dictation').click())
  await vi.waitFor(() => expect(draft().text).toBe('two words'))
  expect(writes()).toBe(false)
  await act(async () => button('Send to AI').click())
  expect(submit).toHaveBeenCalled()
  expect(writes()).toBe(false)
  // The chat closes once the focus leaves it.
  expect(chat.host.contains(document.activeElement)).toBe(true)
  media.mockRestore()
})

it('names an uploaded file also after a message came back into the field meanwhile', async () => {
  const { host, book, options, draft, field } = await prompt()
  let uploaded!: () => void
  const upload = vi.fn(
    (picture: File) => new Promise((done) => (uploaded = () => done(file(picture.name, { kind: 'asset' })))),
  )
  Object.assign(options.vault, { upload })
  const chooser = host.querySelector<HTMLInputElement>('[type=file][multiple]')!
  Object.defineProperty(chooser, 'files', { value: [new File(['x'], 'cat.png')] })
  await act(async () => void chooser.dispatchEvent(new Event('change', { bubbles: true })))
  const id = options.vault.doc!.id
  await act(async () =>
    book.back(id, { id: 'r', conversationId: book.get(id).conversationId!, text: 'What is it?' }),
  )
  await act(async () => uploaded())
  expect(draft().text).toBe('What is it? @image:1 ')
  expect(field()).toContain('What is it? @image 1')
})

it('attaches the other files when one fails, and says which one', async () => {
  const { host, options, draft } = await prompt()
  const upload = vi.fn(async (picture: File) => {
    if (picture.name === 'bad.png') throw new Error('This file is damaged.')
    return file(picture.name, { kind: 'asset' })
  })
  Object.assign(options.vault, { upload })
  const chooser = host.querySelector<HTMLInputElement>('[type=file][multiple]')!
  const files = ['cat.png', 'bad.png', 'dog.png'].map((name) => new File(['x'], name))
  Object.defineProperty(chooser, 'files', { value: files })
  await act(async () => void chooser.dispatchEvent(new Event('change', { bubbles: true })))
  expect(draft().text).toBe('@image:1 @image:2 ')
  expect(draft().passages).toMatchObject([{ file: 'cat.png' }, { file: 'dog.png' }])
  expect(options.onError).toHaveBeenCalledExactlyOnceWith('Could not attach bad.png. This file is damaged.')
})

it('adds a picture from the clipboard where the caret is, like a file of the device', async () => {
  const { options, draft, field, type } = await prompt()
  const upload = vi.fn(async (picture: File) => file(picture.name, { kind: 'asset' }))
  Object.assign(options.vault, { upload })
  await type('What is this?')
  const picture = new File(['png'], 'image.png', { type: 'image/png' })
  await paste([picture])
  expect(upload).toHaveBeenCalledExactlyOnceWith(picture, expect.anything())
  expect(draft().text).toBe('What is this? @image:1 ')
  expect(draft().passages).toMatchObject([{ file: 'image.png' }])
  expect(field()).toContain('What is this? @image 1')
})

it('pastes the text of a document, and not the picture of it that some programs copy too', async () => {
  const { options, draft } = await prompt()
  const upload = vi.fn()
  Object.assign(options.vault, { upload })
  await paste([new File(['png'], 'image.png')], {
    'text/html': '<p>Two words</p>',
    'text/plain': 'Two words',
  })
  expect(draft().text).toBe('Two words')
  expect(upload).not.toHaveBeenCalled()
})

const hello = { from: 0, to: 5, quote: 'hello' }
const paper = { file: 'Wind.pdf', page: 2, quote: 'They grow in calm summers' }

it('adds what is pointed at to the row and at the caret, and keeps its preview without a label', async () => {
  const { point, type, press, draft, row, field, host } = await prompt()
  await type('Does it fit? ')
  await point(hello)
  await type('and ')
  await point(paper)
  expect(draft().text).toBe('Does it fit? @quote:1 and @quote:2 ')
  expect(field()).toContain('@quote 1 and @quote 2')
  expect(row()).toEqual(['1hello', '2They grow in calm summers'])
  // A label says where it is meant. Without one it still goes along.
  await press('Backspace')
  await press('Backspace')
  expect(draft().text).toBe('Does it fit? @quote:1 and ')
  expect(row()).toHaveLength(2)
  // The same words again have the same number.
  await point(paper)
  expect(draft().text).toBe('Does it fit? @quote:1 and @quote:2 ')
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Remove quote 1"]')!.click())
  expect(draft().text).toBe('Does it fit? and @quote:2 ')
  expect(row()).toEqual(['2They grow in calm summers'])
  await press('z', { ctrlKey: true })
  expect(draft().text).toBe('Does it fit? @quote:1 and @quote:2 ')
  expect(row()).toHaveLength(2)
})

it('takes the last one out of an empty field with Backspace', async () => {
  const { point, press, draft, row } = await prompt()
  await point(hello)
  await point(paper)
  for (let i = 0; i < 4; i++) await press('Backspace')
  expect(draft().text).toBe('')
  expect(row()).toHaveLength(2)
  await press('Backspace')
  expect(row()).toEqual(['1hello'])
})

it('offers what the chat points at behind an "@", before the files', async () => {
  const { book, options, point, type, press, offered, draft, row } = await prompt()
  options.vault.entries.push(file('cat.png', { kind: 'asset' }))
  const said = { id: 'q', author: 'user' as const, at: '', text: 'Why?', passages: [{ id: 1, ...hello }] }
  act(() => book.set('page', { conversationId: 'c', conversations: [{ id: 'c', messages: [said] }] }))
  await point({ file: 'cat.png' })
  await type('is ')
  await type('@')
  expect(offered().slice(0, 2)).toEqual(['quote 1', 'image 1'])
  await type('hel')
  expect(offered()).toEqual(['quote 1'])
  await press('Enter')
  expect(draft().text).toBe('@image:1 is @quote:1 ')
  expect(row()).toEqual(['1', '1hello'])
})

const slow: ChatInfo = { id: 'a-1', title: 'Plan [slow] films', at: new Date().toISOString() }

it('points at another chat with an "@", and says what its latest answer is', async () => {
  const chats = [{ ...slow, id: 'here', title: 'This chat' }, slow, { ...slow, id: 'b-2', title: 'Bread' }]
  vi.mocked(getChats).mockResolvedValue({ chats })
  const { host, book, type, press, offered, draft, row, field } = await prompt()
  act(() => book.set('page', { conversationId: 'here' }))
  await type('As in ')
  await type('@')
  expect(offered()).toEqual(['Plan [slow] films', 'Bread', 'Plan', 'Trip'])
  expect(host.querySelector('.is-apart')!.textContent).toBe('Plan')
  // A note with the same words comes first.
  await type('pl')
  expect(offered()).toEqual(['Plan', 'Plan [slow] films'])
  await press('ArrowDown')
  await press('Enter')
  expect(draft().text).toBe('As in @[Plan \\[slow\\] films](/chat/a-1) ')
  expect(field()).toBe('As in @Plan [slow] films ')
  expect(row()).toEqual(['Plan [slow] films'])

  const answer = { id: 'x-ai', author: 'ai' as const, at: slow.at, text: 'Try **Stalker**.' }
  vi.mocked(getChat).mockResolvedValue({ id: 'a-1', title: 'Films', messages: [answer] })
  const label = input.current!.querySelector<HTMLElement>('.ai-mention')!
  const card = () => document.querySelector('.ai-reference-preview')
  await act(async () => label.focus())
  expect(card()!.textContent).toMatch(/^FilmsTry Stalker\.Latest answer, today at /)
  await act(async () => label.blur())
  expect(card()).toBeNull()
  vi.mocked(getRuns).mockResolvedValue([{ id: 'r', prompt: 'And?', at: slow.at, conversationId: 'a-1' }])
  await act(async () => label.focus())
  expect(card()!.textContent).toContain('Still working. This is the latest finished answer.')

  await act(async () => host.querySelector<HTMLElement>('[aria-label="Remove Plan [slow] films"]')!.click())
  expect(draft().text).toBe('As in ')
  expect(row()).toEqual([])
})

it('counts a picture that is chosen by its name as an image', async () => {
  const { options, type, press, draft } = await prompt()
  options.vault.entries.push(file('cat.png', { kind: 'asset' }), file('dog.jpg', { kind: 'asset' }))
  await type('Which one, @cat')
  await press('Enter')
  await type('or @dog')
  await press('Enter')
  expect(draft().text).toBe('Which one, @image:1 or @image:2 ')
})

it('shows a part from its label or its preview, and lights only the other side of it', async () => {
  const { host, editor, point } = await prompt()
  await point(hello)
  const [preview, label] = host.querySelectorAll<HTMLElement>('[data-part="quote:1"]')
  expect(partMarks()).toMatchObject({ note: 'page', parts: [{ id: 1, ...hello }] })
  const lit = () => [preview, label].map(({ classList }) => classList.contains('is-lit'))
  for (const element of [label, preview]) {
    await act(async () => void element.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
    expect(partMarks().onPage).toBe('quote:1')
    expect(lit()).toEqual([false, false])
    await act(async () => void host.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
  }
  act(() => lightInChat('quote:1'))
  expect(lit()).toEqual([false, true])
  act(() => lightInChat())
  expect(lit()).toEqual([false, false])
  await act(async () => preview.querySelector('button')!.click())
  await act(async () => label.click())
  expect(editor.jump).toHaveBeenCalledTimes(2)
})

it('shows all words of a long part beside its preview, also from its label', async () => {
  const long = Array.from({ length: 40 }, (_, line) => `Line ${line} of **many**.`).join('\n\n')
  const { host, point } = await prompt({}, [], long)
  await point({ file: 'Plan.md', quote: 'short' })
  await point({ quote: long, to: long.length })
  const [preview, label] = host.querySelectorAll<HTMLElement>('[data-part="quote:2"]')
  vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue(new DOMRect(400, 600, 100, 30))
  vi.spyOn(preview.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(300, 600, 400, 30))
  const card = () => document.querySelector<HTMLElement>('.ai-reference-preview')
  for (const element of [preview.querySelector('button')!, label]) {
    await act(async () => element.focus())
    expect([...card()!.querySelectorAll('p')].map((p) => p.textContent)).toHaveLength(40)
    expect(card()!.textContent).toContain('Line 39 of many.This note')
    expect(card()!.style.cssText).toContain('left: 450px; top: 593px; max-height: 585px')
    await act(async () => element.blur())
    expect(card()).toBeNull()
  }
})

it('places the prompt expand button in the prompt body corner beside attachments, and toggles writing mode', async () => {
  const { host, type, press } = await prompt()
  await type('First line')
  await press('Enter', { shiftKey: true })
  await type('@pl')
  await press('Enter')
  const body = host.querySelector('.ai-prompt-body')!
  const attached = body.querySelector(':scope > .ai-attached')!
  const controls = body.querySelector(':scope > .ai-controls')!
  const resize = body.querySelector<HTMLButtonElement>(':scope > .ai-resize-prompt')!
  expect(attached).not.toBeNull()
  expect(controls.querySelector('.ai-resize-prompt')).toBeNull()
  expect(resize.getAttribute('aria-label')).toBe('Expand prompt')
  await act(async () => resize.click())
  expect(host.querySelector('.ai-composer')!.classList).toContain('is-writing')
  expect(resize.getAttribute('aria-label')).toBe('Collapse prompt')
  await act(async () => resize.click())
  expect(host.querySelector('.ai-composer')!.classList).not.toContain('is-writing')
})
