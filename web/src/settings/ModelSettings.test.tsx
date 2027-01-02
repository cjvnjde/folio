// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { getModels, saveModels, type AIConfig, type AvailableModel } from '../api'
import type { Session } from '../session/session'
import { type } from '../ui/testing'
import { render } from '../ui/testingDom'
import { ModelSettings } from './ModelSettings'
import { providersKey } from './useCatalog'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getModels: vi.fn(),
  saveModels: vi.fn(),
}))

const config: AIConfig = {
  configured: true,
  endpoint: 'https://example.org',
  model: 'lab/a',
  models: { 'lab/a': [] },
  imageModel: '',
  imageModels: [],
  voiceModel: '',
  wordsModel: '',
}
const model = (id: string, fields: Partial<AvailableModel> = {}): AvailableModel => ({
  id,
  chat: true,
  image: false,
  voice: false,
  levels: [],
  ...fields,
})

beforeEach(() => {
  vi.mocked(saveModels).mockReset()
  vi.mocked(saveModels).mockImplementation(async (choices) => ({ ...config, ...choices }))
})

/** Opens the settings of the models that a provider has. */
async function open(models: AvailableModel[], ai = config) {
  vi.mocked(getModels).mockResolvedValue({ models, config: ai })
  let session = { trusted: false, ai } as Session
  const element = () => <ModelSettings session={session} onSave={save} />
  const save = vi.fn((next: AIConfig) => {
    session = { ...session, ai: next }
  })
  const { host, update } = await render(element())
  const find = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`)
  return {
    host,
    save,
    find,
    /** The names in a group, with a star at the default one. */
    rows: (use: string) =>
      [...find(use)!.querySelectorAll('.model-row')].map(
        (row) =>
          row.querySelector('.model-name')!.textContent + (row.querySelector('.model-default') ? '*' : ''),
      ),
    async click(name: string) {
      const button = [...document.querySelectorAll('button')].find((b) => b.textContent === name)
      await act(async () => (find(name) ?? button!).click())
      await update(element())
    },
    // A list of Base UI takes a press of the mouse, not only its click.
    async choose(name: string) {
      const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      const option = options.find((o) => o.textContent.startsWith(name))!
      await act(async () => {
        for (const event of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
          option.dispatchEvent(new MouseEvent(event, { bubbles: true }))
      })
      await update(element())
    },
    options: () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent),
  }
}

it('shows only the models that are on, and adds others from a search', async () => {
  const price = { read: 0.25, written: 2 }
  const page = await open([
    model('lab/a'),
    model('lab/b', { levels: ['low', 'high'], price }),
    model('lab/free', { price: { read: 0, written: 0 } }),
    model('lab/ears', { chat: false, voice: true }),
  ])
  expect(page.rows('Chat')).toEqual(['lab/a*'])
  expect(page.rows('Voice')).toEqual([])
  expect(page.host.textContent).not.toContain('Not saved yet')

  await page.click('Add a model: Chat')
  expect(page.options()).toEqual(['lab/b$0.25 / $2', 'lab/freeFree'])
  type(page.find('Search models') as HTMLInputElement, 'LAB/b')
  expect(page.options()).toEqual(['lab/b$0.25 / $2'])
  await page.choose('lab/b')
  await page.click('Add a model: Voice')
  await page.choose('lab/ears')
  await page.click('Add a model: Suggested words')
  expect(page.options()).toEqual(['lab/a', 'lab/b$0.25 / $2', 'lab/freeFree'])
  await page.choose('lab/free')
  expect(page.rows('Chat')).toEqual(['lab/a*', 'lab/b'])
  expect(page.rows('Voice')).toEqual(['lab/ears'])
  expect(page.rows('Suggested words')).toEqual(['lab/free'])

  await page.click('Default: lab/b')
  expect(page.find('Default: lab/b')!.ariaPressed).toBe('true')
  await page.click('Remove lab/a')
  await page.click('Save models')
  expect(vi.mocked(saveModels).mock.lastCall![0]).toMatchObject({
    model: 'lab/b',
    models: { 'lab/b': ['low', 'high'] },
    voiceModel: 'lab/ears',
    wordsModel: 'lab/free',
  })
  expect(page.save).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'lab/b' }))
  expect(page.host.textContent).not.toContain('Not saved yet')
})

it('takes everything back with Cancel', async () => {
  const page = await open([model('lab/a')])
  await page.click('Remove lab/a')
  expect(page.rows('Chat')).toEqual([])
  expect(page.host.textContent).toContain('Not saved yet')
  await page.click('Cancel')
  expect(page.rows('Chat')).toEqual(['lab/a*'])
  expect(saveModels).not.toHaveBeenCalled()
})

it('shows what a model costs, and keeps the price of the owner instead', async () => {
  const price = { read: 1, written: 5, cached: 0.1 }
  const ai = { ...config, models: { 'lab/a': [], noname: [] } }
  const page = await open([model('lab/a', { price }), model('noname')], ai)
  const field = (id: string, what: string) => page.find(`Price for what ${id} ${what}`) as HTMLInputElement
  await page.click('lab/a')
  await page.click('noname')
  expect(field('lab/a', 'reads').placeholder).toBe('1')
  expect(field('noname', 'reads').placeholder).toBe('–')
  type(field('lab/a', 'writes'), '8')
  // Half a price is none.
  type(field('noname', 'reads'), '2')
  await page.click('Save models')
  expect(vi.mocked(saveModels).mock.lastCall![0].prices).toEqual({
    'lab/a': { read: 1, written: 8, cached: 0.1 },
  })
})

it('shows the thinking level of each model and each role', async () => {
  const ai: AIConfig = {
    ...config,
    models: { 'lab/a': ['low'], big: ['low', 'high'], small: [] },
    defaultEffort: 'low',
    efforts: { big: 'high' },
    advanced: { model: 'big', effort: 'low' },
    cheap: { model: 'small', effort: '' },
  }
  const page = await open(
    [model('lab/a', { levels: ['low'] }), model('big', { levels: ['low', 'high'] }), model('small')],
    ai,
  )
  const field = (name: string) => page.find(name)?.textContent
  expect(field('Thinking level of lab/a')).toBe('low')
  expect(field('Thinking level of big')).toBe('high')
  expect(field('Thinking level of small')).toBeUndefined()
  expect(field('Advanced model')).toBe('big')
  expect(field('Thinking level of the advanced model')).toBe('low')
  expect(field('Cheap model')).toBe('small')
  expect(field('Thinking level of the cheap model')).toBeUndefined()
})

it('leaves out what the provider no longer has, once something is changed', async () => {
  const ai = { ...config, models: { 'lab/a': [], gone: [] }, model: 'gone' }
  const page = await open([model('lab/a'), model('lab/b')], ai)
  expect(page.rows('Chat')).toHaveLength(2)
  await page.click('Add a model: Chat')
  await page.choose('lab/b')
  expect(page.rows('Chat')).toEqual(['lab/a*', 'lab/b'])
  expect(page.host.textContent).toContain('no longer has')
})

it('keeps role dropdown labels concise when all chat models share one provider', async () => {
  const providers = [
    {
      id: '',
      name: 'generativelanguage',
      host: 'generativelanguage.googleapis.com',
      source: 'env' as const,
      status: 'active' as const,
    },
    {
      id: 'p_or',
      name: 'openrouter',
      host: 'openrouter.ai',
      source: 'settings' as const,
      status: 'active' as const,
    },
  ]
  const page = await open(
    [
      model('models/gemini-4-neon', { levels: ['medium'] }),
      model('models/gemini-4-carbon', { levels: ['high'] }),
    ],
    {
      ...config,
      providers,
      model: 'models/gemini-4-neon',
      models: { 'models/gemini-4-neon': ['medium'], 'models/gemini-4-carbon': ['high'] },
      advanced: { model: 'models/gemini-4-carbon', effort: 'high' },
      cheap: { model: 'models/gemini-4-neon', effort: '' },
    },
  )
  expect(page.find('Advanced model')?.textContent).toBe('gemini-4-carbon')
  expect(page.find('Cheap model')?.textContent).toBe('gemini-4-neon')
})

it('shows model name before provider in role dropdowns across multiple providers', async () => {
  const providers = [
    {
      id: '',
      name: 'generativelanguage',
      host: 'generativelanguage.googleapis.com',
      source: 'env' as const,
      status: 'active' as const,
    },
    {
      id: 'p_or',
      name: 'openrouter',
      host: 'openrouter.ai',
      source: 'settings' as const,
      status: 'active' as const,
    },
  ]
  const page = await open(
    [
      model('models/gemini-4-neon', { levels: ['medium'] }),
      model('models/gemini-4-carbon', { levels: ['high'] }),
      model('p_or::anthropic/claude-sonnet'),
    ],
    {
      ...config,
      providers,
      model: 'models/gemini-4-neon',
      models: {
        'models/gemini-4-neon': ['medium'],
        'models/gemini-4-carbon': ['high'],
        'p_or::anthropic/claude-sonnet': [],
      },
      advanced: { model: 'models/gemini-4-carbon', effort: 'high' },
      cheap: { model: 'p_or::anthropic/claude-sonnet', effort: '' },
    },
  )
  expect(page.find('Advanced model')?.textContent).toBe('gemini-4-carbon · generativelanguage')
  expect(page.find('Cheap model')?.textContent).toBe('claude-sonnet · openrouter')
})

it('says what went wrong, and loads the models again', async () => {
  const page = await open([model('lab/a'), model('lab/b')])
  vi.mocked(saveModels).mockRejectedValueOnce(new Error('Choose available chat models.'))
  await page.click('Add a model: Chat')
  await page.choose('lab/b')
  vi.mocked(getModels).mockClear()
  await page.click('Save models')
  expect(page.host.querySelector('[role="alert"]')!.textContent).toBe('Choose available chat models.')
  expect(getModels).toHaveBeenCalledOnce()
  expect(page.rows('Chat')).toHaveLength(2)
})

it('includes provider name and URL path in providersKey', () => {
  const base: AIConfig = {
    configured: true,
    endpoint: 'https://example.org',
    model: '',
    models: {},
    imageModel: '',
    imageModels: [],
    voiceModel: '',
    wordsModel: '',
    providers: [
      {
        id: 'p_1',
        name: 'openrouter',
        host: 'proxy.example',
        url: 'https://proxy.example/a/v1',
        source: 'settings',
        status: 'active',
      },
    ],
  }
  const renamed = { ...base, providers: [{ ...base.providers![0], name: 'or' }] }
  const moved = { ...base, providers: [{ ...base.providers![0], url: 'https://proxy.example/b/v1' }] }
  expect(providersKey(renamed)).not.toBe(providersKey(base))
  expect(providersKey(moved)).not.toBe(providersKey(base))
})

it('aborts in-flight getModels on unmount and ignores its result', async () => {
  let resolve!: (value: { models: AvailableModel[]; config: AIConfig }) => void
  let signal: AbortSignal | undefined
  vi.mocked(getModels).mockImplementationOnce((s) => {
    signal = s
    return new Promise((r) => {
      resolve = r
    })
  })
  const onSave = vi.fn()
  const session = { trusted: false, ai: config } as Session
  const { update } = await render(<ModelSettings session={session} onSave={onSave} />)
  await update(null)
  expect(signal?.aborted).toBe(true)
  await act(async () => resolve({ models: [model('lab/a')], config }))
  expect(onSave).not.toHaveBeenCalled()
})

it('sorts native decision models ahead of chat models and tags Native vs Emulated', async () => {
  const page = await open([
    model('lab/a'),
    model('lab/decider', { chat: false, decision: true }),
    model('lab/ears', { chat: false, voice: true }),
  ])
  await page.click('Add a model: Decisions')
  expect(page.options()).toEqual(['lab/decider', 'lab/a'])
  const sections = [...document.querySelectorAll('.model-picker-section')].map((el) => el.textContent)
  expect(sections).toEqual(['Native decision models', 'Emulated with a chat model'])

  await page.choose('lab/decider')
  expect(page.rows('Decisions')).toEqual(['lab/decider'])
  expect(page.find('Decisions')!.querySelector('.model-kind')!.textContent).toBe('Native')
  await page.click('Save models')
  expect(vi.mocked(saveModels).mock.lastCall![0].decisionModel).toBe('lab/decider')

  await page.click('Add a model: Decisions')
  await page.choose('lab/a')
  expect(page.find('Decisions')!.querySelector('.model-kind')!.textContent).toBe('Emulated')
})
