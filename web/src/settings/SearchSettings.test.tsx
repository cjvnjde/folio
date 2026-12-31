// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  cancelSearchReindex,
  clearSearchIndex,
  estimateSearchIndex,
  getModels,
  getSearchStatus,
  reindexSearch,
  saveSearchSettings,
  testSearch,
  type AIConfig,
  type SearchIndexStatus,
  type SearchStatusResponse,
} from '../api'
import type { Session } from '../session/session'
import { type } from '../ui/testing'
import { giveDialogs, render } from '../ui/testingDom'
import { SearchSettings } from './SearchSettings'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getModels: vi.fn(),
  getSearchStatus: vi.fn(),
  saveSearchSettings: vi.fn(),
  testSearch: vi.fn(),
  reindexSearch: vi.fn(),
  cancelSearchReindex: vi.fn(),
  clearSearchIndex: vi.fn(),
  estimateSearchIndex: vi.fn(),
}))

giveDialogs()

const baseConfig: AIConfig = {
  configured: true,
  canManage: true,
  endpoint: 'https://openrouter.ai',
  model: 'anthropic/claude-sonnet',
  models: { 'anthropic/claude-sonnet': [] },
  imageModel: '',
  imageModels: [],
  voiceModel: '',
  wordsModel: '',
  providers: [
    {
      id: 'p_local',
      name: 'ollama',
      url: 'http://127.0.0.1:11434/v1',
      host: '127.0.0.1:11434',
      source: 'settings',
      local: true,
      status: 'active',
    },
    {
      id: 'p_or',
      name: 'openrouter',
      url: 'https://openrouter.ai/api/v1',
      host: 'openrouter.ai',
      source: 'settings',
      status: 'active',
    },
    {
      id: 'p_ant',
      name: 'anthropic',
      url: 'https://api.anthropic.com',
      host: 'api.anthropic.com',
      source: 'settings',
      status: 'active',
    },
  ],
  localHosts: ['127.0.0.1:11434'],
  search: { webBackend: 'auto', papersEnabled: true },
}

const baseStatus: SearchStatusResponse = {
  settings: { webBackend: 'auto', papersEnabled: true },
  index: {
    offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
    state: 'idle',
  },
}

const session = {
  ai: baseConfig,
  trusted: false,
  theme: 'system',
  vaultName: 'Test',
  uploadLimit: 64 << 20,
} as Session

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(estimateSearchIndex).mockResolvedValue({ files: 3, tokens: 900, local: true })
  vi.mocked(getModels).mockResolvedValue({
    config: baseConfig,
    models: [
      {
        id: 'p_local::multilingual-e5-small',
        providerId: 'p_local',
        provider: 'ollama',
        chat: false,
        image: false,
        voice: false,
        embedding: true,
      },
      {
        id: 'p_or::openai/text-embedding-3-small',
        providerId: 'p_or',
        provider: 'openrouter',
        chat: false,
        image: false,
        voice: false,
        embedding: true,
        price: { read: 0.02, written: 0 },
      },
      {
        id: 'p_ant::claude-sonnet-4',
        providerId: 'p_ant',
        provider: 'anthropic',
        chat: true,
        image: false,
        voice: false,
        embedding: false,
      },
    ],
  })
  vi.mocked(getSearchStatus).mockResolvedValue(baseStatus)
})

async function answer(name: string) {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>('dialog footer button')]
  await act(async () => buttons.find((b) => b.textContent === name)!.click())
}

async function chooseOption(prefix: string) {
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
  const option = options.find((o) => o.textContent.includes(prefix))
  expect(option, `option containing "${prefix}"`).toBeTruthy()
  await act(async () => {
    for (const event of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
      option!.dispatchEvent(new MouseEvent(event, { bubbles: true }))
  })
}

it('renders stacked Web, Academic papers, and Vault search sections and tests search', async () => {
  vi.mocked(testSearch).mockResolvedValue({ ok: true, count: 5, latencyMs: 120 })
  const onSave = vi.fn()
  const { host, button } = await render(<SearchSettings session={session} onSave={onSave} />)
  await act(async () => {})

  expect(host.textContent).toContain('Web search')
  expect(host.textContent).toContain('Academic papers')
  expect(host.textContent).toContain('Vault search')
  expect(host.textContent).toContain('12 notes · 2 PDFs indexed')
  expect(host.textContent).not.toContain('stored encrypted')

  await act(async () => {
    button('Test search').click()
  })
  expect(testSearch).toHaveBeenCalledWith(expect.objectContaining({ kind: 'web', webBackend: 'auto' }))
  expect(host.textContent).toContain('Connected · 5 results · 120 ms')
})

it('filters and searches semantic models with ModelPicker and excludes providers without embeddings', async () => {
  vi.mocked(saveSearchSettings).mockResolvedValue({
    settings: {
      webBackend: 'auto',
      papersEnabled: true,
      semanticModel: 'p_or::openai/text-embedding-3-small',
    },
    index: {
      offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
      state: 'idle',
      desiredModel: 'p_or::openai/text-embedding-3-small',
    },
  })

  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  await act(async () => {})

  const trigger = host.querySelector<HTMLButtonElement>('.model-select-trigger')!
  expect(trigger.textContent).toContain('Off')
  await act(async () => {
    trigger.click()
  })

  // Provider filter pills show only providers with embedding models (not anthropic)
  const filterButtons = [...document.querySelectorAll('.model-filters button')].map((b) => b.textContent)
  expect(filterButtons).toEqual(['All', 'ollama', 'openrouter'])

  // Non-embedding Anthropic model is excluded; OpenRouter price is shown
  const initialOptions = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)
  expect(initialOptions).toEqual([
    'multilingual-e5-smallollama',
    'openai/text-embedding-3-smallopenrouter$0.02 / $0',
  ])

  // Filter by provider
  await act(async () => {
    const orFilter = [...document.querySelectorAll<HTMLButtonElement>('.model-filters button')].find(
      (b) => b.textContent === 'openrouter',
    )!
    orFilter.click()
  })
  expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual([
    'openai/text-embedding-3-smallopenrouter$0.02 / $0',
  ])

  // Reset to All and search by name
  await act(async () => {
    const allFilter = [...document.querySelectorAll<HTMLButtonElement>('.model-filters button')].find(
      (b) => b.textContent === 'All',
    )!
    allFilter.click()
  })
  type(document.querySelector<HTMLInputElement>('[aria-label="Search models"]')!, 'text-embedding')
  expect([...document.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual([
    'openai/text-embedding-3-smallopenrouter$0.02 / $0',
  ])

  await chooseOption('text-embedding-3-small')
  expect(saveSearchSettings).toHaveBeenCalledWith({ semanticModel: 'p_or::openai/text-embedding-3-small' })
})

it('toggles paper search, avoids duplicating active cached model, and triggers re-index / cancel / clear', async () => {
  vi.mocked(saveSearchSettings).mockResolvedValue({
    settings: { webBackend: 'auto', papersEnabled: false, semanticModel: 'p_local::multilingual-e5-small' },
    index: {
      offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
      state: 'ready',
      desiredModel: 'p_local::multilingual-e5-small',
      activeModel: 'p_local::multilingual-e5-small',
      chunks: 45,
      bytes: 72000,
      cachedModels: [
        { model: 'p_local::multilingual-e5-small', files: 14, chunks: 45, bytes: 72000 },
        { model: 'p_or::openai/text-embedding-3-small', files: 14, chunks: 45, bytes: 142000 },
      ],
    },
    config: {
      ...baseConfig,
      search: { webBackend: 'auto', papersEnabled: false, semanticModel: 'p_local::multilingual-e5-small' },
    },
  })
  vi.mocked(getSearchStatus).mockResolvedValue({
    settings: { webBackend: 'auto', papersEnabled: true, semanticModel: 'p_local::multilingual-e5-small' },
    index: {
      offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
      state: 'ready',
      desiredModel: 'p_local::multilingual-e5-small',
      activeModel: 'p_local::multilingual-e5-small',
      chunks: 45,
      bytes: 72000,
      cachedModels: [
        { model: 'p_local::multilingual-e5-small', files: 14, chunks: 45, bytes: 72000 },
        { model: 'p_or::openai/text-embedding-3-small', files: 14, chunks: 45, bytes: 142000 },
      ],
    },
  })
  vi.mocked(reindexSearch).mockResolvedValue({
    offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
    state: 'indexing',
    batchMode: true,
    desiredModel: 'p_local::multilingual-e5-small',
    indexedFiles: 5,
    totalFiles: 14,
  })
  vi.mocked(cancelSearchReindex).mockResolvedValue({
    offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
    state: 'idle',
    desiredModel: 'p_local::multilingual-e5-small',
  })
  vi.mocked(clearSearchIndex).mockResolvedValue({
    offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
    state: 'idle',
  })

  const { host, button } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  await act(async () => {})

  // Active model is shown once in status line; only the other cached model is in .search-cache-list
  expect(host.textContent).toContain('45 chunks · 70.3 KB')
  const cacheRows = [...host.querySelectorAll('.search-cache-row')]
  expect(cacheRows).toHaveLength(1)
  expect(cacheRows[0].textContent).toContain('text-embedding-3-small')

  const paperSwitch = host.querySelector<HTMLInputElement>('input[role="switch"]')
  expect(paperSwitch?.checked).toBe(true)
  await act(async () => {
    paperSwitch!.click()
  })
  expect(saveSearchSettings).toHaveBeenCalledWith({ papersEnabled: false })

  await act(async () => {
    button('Re-index').click()
  })
  expect(reindexSearch).toHaveBeenCalledWith(true)
  expect(host.textContent).toContain('Batch indexing (50% off) · 5 / 14 files')

  await act(async () => {
    button('Cancel').click()
  })
  expect(cancelSearchReindex).toHaveBeenCalled()

  // Turn off button clears semanticModel
  vi.mocked(saveSearchSettings).mockResolvedValueOnce({
    settings: { webBackend: 'auto', papersEnabled: false, semanticModel: '' },
    index: { offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 }, state: 'idle' },
  })
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="Turn off semantic search"]')!.click()
  })
  expect(saveSearchSettings).toHaveBeenLastCalledWith({ semanticModel: '' })
})

it('preserves unsaved web search draft fields when saving papers or semantic settings', async () => {
  vi.mocked(saveSearchSettings).mockResolvedValue({
    settings: { webBackend: 'auto', papersEnabled: false },
    index: baseStatus.index,
  })
  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  await act(async () => {})

  // Switch web search backend to SearXNG and type an unsaved endpoint URL.
  const selectTrigger = host.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async () => {
    selectTrigger.click()
  })
  await chooseOption('SearXNG')
  const urlInput = host.querySelector<HTMLInputElement>('[aria-label="SearXNG endpoint URL"]')!
  type(urlInput, 'https://searx.example.com/search')

  // Toggle Academic papers off — must NOT wipe out the unsaved SearXNG draft!
  const paperSwitch = host.querySelector<HTMLInputElement>('input[role="switch"]')!
  await act(async () => {
    paperSwitch.click()
  })
  expect(host.querySelector<HTMLInputElement>('[aria-label="SearXNG endpoint URL"]')?.value).toBe(
    'https://searx.example.com/search',
  )
})

it('ignores a stale search test result after changing the web search address', async () => {
  let finishTest!: (value: { ok: boolean; count: number; latencyMs: number }) => void
  vi.mocked(testSearch).mockReturnValueOnce(new Promise((resolve) => (finishTest = resolve)))

  const { host, button } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  await act(async () => {})

  const selectTrigger = host.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async () => {
    selectTrigger.click()
  })
  await chooseOption('SearXNG')
  const urlInput = host.querySelector<HTMLInputElement>('[aria-label="SearXNG endpoint URL"]')!
  type(urlInput, 'https://old.example.com/search')
  await act(async () => {
    button('Test').click()
  })
  expect(host.textContent).toContain('Testing…')

  // Change URL while test is in flight, then resolve the old test response.
  type(urlInput, 'https://new.example.com/search')
  await act(async () => {
    finishTest({ ok: true, count: 9, latencyMs: 50 })
  })
  expect(host.textContent).not.toContain('Connected · 9 results')
})

const embedModel = 'p_local::multilingual-e5-small'
const cachedModels = [{ model: embedModel, files: 9, chunks: 45, bytes: 72000 }]

it.each<[Partial<SearchIndexStatus>, string, string, boolean]>([
  [{ state: 'paused', cachedModels }, 'Paused · 45 chunks', 'Continue', false],
  [{ state: 'error', error: 'It broke.', cachedModels }, '45 chunks', 'Try again', false],
  [{ state: 'paused' }, 'Not indexed yet', 'Index now', false],
  [{ state: 'ready', chunks: 45, bytes: 72000, cachedModels }, '45 chunks', 'Re-index', true],
  [{ state: 'ready', chunks: 1, bytes: 900, cachedModels }, '1 chunk · 900 B', 'Re-index', true],
  [{ state: 'ready', chunks: 45, partialFiles: 2, cachedModels }, '2 files incomplete', 'Re-index', true],
])('goes on with an index that is not complete: %o', async (index, says, action, force) => {
  vi.mocked(getSearchStatus).mockResolvedValue({
    settings: { ...baseStatus.settings, semanticModel: embedModel },
    index: { ...baseStatus.index, desiredModel: embedModel, ...index },
  })
  vi.mocked(reindexSearch).mockResolvedValue({
    ...baseStatus.index,
    desiredModel: embedModel,
    state: 'indexing',
  })
  const { host, button } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  expect(host.querySelector('.search-progress-meta')?.textContent).toContain(says)
  await act(async () => button(action).click())
  expect(reindexSearch).toHaveBeenCalledWith(force)
  expect(host.textContent).toContain('Indexing…')
})

it('tells why the last search by meaning failed', async () => {
  vi.mocked(getSearchStatus).mockResolvedValue({
    settings: { ...baseStatus.settings, semanticModel: embedModel },
    index: { ...baseStatus.index, state: 'ready', cachedModels, queryError: 'No credits.' },
  })
  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('No credits.')
})

it('says when a change was not saved, and shows what still applies', async () => {
  vi.mocked(getSearchStatus).mockResolvedValue(baseStatus)
  vi.mocked(saveSearchSettings).mockRejectedValue(new Error('No connection.'))
  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  const provider = host.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async () => provider.click())
  await chooseOption('Off')
  expect(provider.textContent).toBe('Auto (AI provider)')
  expect(host.querySelector('[data-setting-id="search-web"] [role="alert"]')?.textContent).toBe(
    'No connection.',
  )

  const papers = host.querySelector<HTMLInputElement>('input[role="switch"]')!
  await act(async () => papers.click())
  expect(papers.checked).toBe(true)
  expect(host.querySelector('[data-setting-id="search-papers"] [role="alert"]')?.textContent).toBe(
    'No connection.',
  )
})

it('never keeps a typed key for another service', async () => {
  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  const provider = host.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async () => provider.click())
  await chooseOption('Brave Search')
  const key = () => host.querySelector<HTMLInputElement>('[aria-label="Web search API key"]')!
  type(key(), 'brave-key')
  await act(async () => provider.click())
  await chooseOption('Tavily')
  expect(key().value).toBe('')
})

it('saves keys for papers only when there is one', async () => {
  const { host, button } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  await act(async () => button('Configure').click())
  expect(button('Save keys').disabled).toBe(true)
  type(host.querySelector<HTMLInputElement>('[aria-label="OpenAlex API key"]')!, 'key')
  expect(button('Save keys').disabled).toBe(false)
})

it('removes a saved key for papers', async () => {
  const saved = { ...baseStatus, settings: { ...baseStatus.settings, papersOpenAlexKey: true } }
  vi.mocked(getSearchStatus).mockResolvedValue(saved)
  const { host, button } = await render(
    <SearchSettings
      session={{ ...session, ai: { ...baseConfig, search: saved.settings } }}
      onSave={vi.fn()}
    />,
  )
  await act(async () => button('Configure').click())
  expect(host.querySelector('[aria-label="Remove Semantic Scholar key"]')).toBeNull()
  vi.mocked(saveSearchSettings).mockResolvedValueOnce(baseStatus)
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Remove OpenAlex API key"]')!.click())
  expect(saveSearchSettings).toHaveBeenCalledExactlyOnceWith({ clearOpenAlexKey: true })
  expect(host.querySelector('[aria-label="Remove OpenAlex API key"]')).toBeNull()
})

it('asks before a paid index is cleared', async () => {
  const models = [
    { model: embedModel, files: 9, chunks: 45, bytes: 72000 },
    { model: 'p_or::openai/text-embedding-3-small', files: 9, chunks: 45, bytes: 72000 },
  ]
  vi.mocked(getSearchStatus).mockResolvedValue({
    ...baseStatus,
    index: { ...baseStatus.index, cachedModels: models },
  })
  vi.mocked(clearSearchIndex).mockResolvedValue(baseStatus.index)
  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  const clear = (row: number) =>
    act(async () =>
      [...host.querySelectorAll('.search-cache-row')][row].querySelector<HTMLElement>('.is-danger')!.click(),
    )
  await clear(1)
  expect(clearSearchIndex).not.toHaveBeenCalled()
  await answer('Clear')
  expect(clearSearchIndex).toHaveBeenCalledExactlyOnceWith(models[1].model)
})

it('clears the index of a model of your own at once', async () => {
  vi.mocked(getSearchStatus).mockResolvedValue({
    ...baseStatus,
    index: { ...baseStatus.index, cachedModels },
  })
  vi.mocked(clearSearchIndex).mockResolvedValue(baseStatus.index)
  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  await act(async () => host.querySelector<HTMLElement>('.search-cache-row .is-danger')!.click())
  expect(clearSearchIndex).toHaveBeenCalledExactlyOnceWith(embedModel)
})

it('closes its forms with Escape, which leaves the page only without one', async () => {
  const { host, button } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  const left = vi.fn()
  document.body.addEventListener('keydown', left)
  const escape = (from: Element) =>
    act(async () => void from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  const provider = host.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async () => provider.click())
  await chooseOption('Brave Search')
  await escape(host.querySelector('[aria-label="Web search API key"]')!)
  expect([provider.textContent, document.activeElement]).toEqual(['Auto (AI provider)', provider])

  await act(async () => button('Configure').click())
  await escape(host.querySelector('[aria-label="OpenAlex API key"]')!)
  expect(host.querySelector('[aria-label="OpenAlex API key"]')).toBeNull()
  expect(document.activeElement).toBe(button('Configure'))
  expect(left).not.toHaveBeenCalled()

  await escape(button('Configure'))
  expect(left).toHaveBeenCalledOnce()
  document.body.removeEventListener('keydown', left)
})

it('says that saved keys can no longer be read, and asks for them again', async () => {
  const issue = "Saved key can't be read. Enter it again."
  const settings = {
    webBackend: 'brave' as const,
    webHasKey: true,
    webIssue: issue,
    papersEnabled: true,
    papersOpenAlexKey: true,
    papersIssue: issue,
  }
  vi.mocked(getSearchStatus).mockResolvedValue({ ...baseStatus, settings })
  const ai = { ...baseConfig, search: settings }
  const { host } = await render(<SearchSettings session={{ ...session, ai }} onSave={vi.fn()} />)
  const notices = (part: string) =>
    [...host.querySelectorAll(`[data-setting-id="${part}"] .conn-notice`)].map((notice) => notice.textContent)
  expect(notices('search-web')).toEqual([issue])
  expect(notices('search-papers')).toEqual([issue])
  // There is nothing to keep.
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Web search API key"]')!
  expect(field.placeholder).toBe('Enter API key')
})

it.each([
  [
    { files: 1, tokens: 900, cost: 0.0000018 },
    'Index 1 file?',
    '900 tokens go to openrouter, for under $0.001.',
  ],
  [
    { files: 1345, tokens: 1_234_000, cost: 0.0247 },
    'Index 1,345 files?',
    '1.2M tokens go to openrouter, for about $0.025.',
  ],
  [
    { files: 3, tokens: 12_000 },
    'Index 3 files?',
    '12K tokens go to openrouter. Folio doesn’t know the price.',
  ],
])('says what an index costs before it is made: %o', async (estimate, title, says) => {
  vi.mocked(getSearchStatus).mockResolvedValue(baseStatus)
  vi.mocked(estimateSearchIndex).mockResolvedValue(estimate)
  vi.mocked(saveSearchSettings).mockResolvedValue(baseStatus)
  const { host } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  const choose = async () => {
    await act(async () => host.querySelector<HTMLButtonElement>('.model-select-trigger')!.click())
    await chooseOption('text-embedding-3-small')
  }
  await choose()
  const dialog = document.querySelector('dialog')!
  expect(dialog.textContent).toContain(title)
  expect(dialog.textContent).toContain(says)
  await answer('Cancel')
  expect(saveSearchSettings).not.toHaveBeenCalled()

  await choose()
  await answer('Index')
  expect(saveSearchSettings).toHaveBeenCalledWith({ semanticModel: 'p_or::openai/text-embedding-3-small' })
})

it('asks before a paid index is made again, and not before it goes on', async () => {
  const model = 'p_or::openai/text-embedding-3-small'
  const status = (state: string) => ({
    settings: { ...baseStatus.settings, semanticModel: model },
    index: { ...baseStatus.index, desiredModel: model, state, cachedModels: [{ ...cachedModels[0], model }] },
  })
  vi.mocked(estimateSearchIndex).mockResolvedValue({ files: 9, tokens: 20_000, cost: 0.02 })
  vi.mocked(getSearchStatus).mockResolvedValue(status('ready'))
  vi.mocked(reindexSearch).mockResolvedValue(status('paused').index)
  const { button } = await render(<SearchSettings session={session} onSave={vi.fn()} />)
  await act(async () => button('Re-index').click())
  expect(estimateSearchIndex).toHaveBeenCalledWith(model, true)
  expect(reindexSearch).not.toHaveBeenCalled()
  expect(document.querySelector('dialog')!.textContent).toContain('Index 9 files again?')
  await answer('Index')
  expect(reindexSearch).toHaveBeenCalledWith(true)
  await act(async () => button('Continue').click())
  expect(reindexSearch).toHaveBeenLastCalledWith(false)
})
