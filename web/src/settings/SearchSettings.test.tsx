// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  cancelSearchReindex,
  clearSearchIndex,
  getModels,
  getSearchStatus,
  reindexSearch,
  saveSearchSettings,
  testSearch,
  type AIConfig,
  type SearchStatusResponse,
} from '../api'
import type { Session } from '../session/session'
import { render } from '../ui/testingDom'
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
}))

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
    ],
  })
  vi.mocked(getSearchStatus).mockResolvedValue(baseStatus)
})

it('renders stacked Web, Academic papers, and Vault search sections and tests search', async () => {
  vi.mocked(testSearch).mockResolvedValue({ ok: true, count: 5, latencyMs: 120 })
  const onSave = vi.fn()
  const { host, button } = await render(<SearchSettings session={session} onSave={onSave} />)
  await act(async () => {})

  expect(host.textContent).toContain('Web search')
  expect(host.textContent).toContain('Academic papers')
  expect(host.textContent).toContain('Vault search')
  expect(host.textContent).toContain('12 notes and 2 PDFs (18 pages) indexed locally')

  await act(async () => {
    button('Test search').click()
  })
  expect(testSearch).toHaveBeenCalledWith(expect.objectContaining({ kind: 'web', webBackend: 'auto' }))
  expect(host.textContent).toContain('Connected · 5 results · 120 ms')
})

it('toggles paper search and triggers semantic re-index / cancel', async () => {
  vi.mocked(saveSearchSettings).mockResolvedValue({
    settings: { webBackend: 'auto', papersEnabled: false, semanticModel: 'p_local::multilingual-e5-small' },
    index: {
      offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
      state: 'ready',
      desiredModel: 'p_local::multilingual-e5-small',
      activeModel: 'p_local::multilingual-e5-small',
      chunks: 45,
      bytes: 72000,
      cachedModels: [{ model: 'p_local::multilingual-e5-small', files: 14, chunks: 45, bytes: 72000 }],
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
      cachedModels: [{ model: 'p_local::multilingual-e5-small', files: 14, chunks: 45, bytes: 72000 }],
    },
  })
  vi.mocked(reindexSearch).mockResolvedValue({
    offline: { notes: 12, pdfs: 2, pdfPages: 18, pdfPending: 0 },
    state: 'indexing',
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
  expect(host.textContent).toContain('Indexing in background · 5 / 14 files')

  await act(async () => {
    button('Cancel').click()
  })
  expect(cancelSearchReindex).toHaveBeenCalled()
})
