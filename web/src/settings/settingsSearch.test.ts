import { describe, expect, it } from 'vitest'
import type { AIConfig, GitStatus } from '../api'
import type { Session } from '../session/session'
import type { SettingsValues } from './values'
import {
  buildSettingsIndex,
  groupSettingsResults,
  searchSettings,
  type SearchIndexInput,
} from './settingsSearch'

const baseAI = {
  configured: true,
  canManage: true,
  endpoint: 'example.org',
  model: 'openrouter::anthropic/claude-sonnet',
  models: { 'openrouter::anthropic/claude-sonnet': ['medium'] },
  imageModels: ['openrouter::openai/gpt-image-1'],
  voiceModel: 'openrouter::openai/whisper',
  wordsModel: 'openrouter::openai/gpt-mini',
  providers: [
    { id: 'p1', name: 'OpenRouter', host: 'openrouter.ai', status: 'active' },
    { id: 'p2', name: 'Local Ollama', host: '127.0.0.1:11434', status: 'active' },
  ],
  allServers: [{ id: 's1', name: 'github', host: 'api.githubcopilot.com', status: 'active' }],
  search: { webBackend: 'brave', papersEnabled: true, semanticModel: 'p1::text-embedding-3-small' },
} as unknown as AIConfig

const baseValues: SettingsValues = {
  theme: 'dark',
  fontSize: 16,
  contentWidth: 'medium',
  skinTone: 'medium',
  revealMarkup: true,
  invisibles: false,
  spelling: true,
  shortcuts: {},
  ai: { enabled: true },
}

function makeInput(overrides: Partial<SearchIndexInput> = {}): SearchIndexInput {
  return {
    session: { trusted: true, theme: 'system', ai: baseAI } as Session,
    values: baseValues,
    dictionaries: [{ id: 'fi', name: 'Finnish' }],
    git: { mode: 'two-way', remote: 'https://github.com/you/notes.git', remoteBranch: 'main' } as GitStatus,
    gitStuck: false,
    touch: false,
    phone: false,
    remember: true,
    memoryCount: 2,
    canNotify: true,
    ...overrides,
  }
}

describe('settingsSearch', () => {
  it('indexes settings across areas, AI sub-pages, shortcuts, providers, MCP servers, and dictionaries', () => {
    const items = buildSettingsIndex(makeInput())
    expect(searchSettings(items, 'brave').map((i) => i.id)).toContain('search-web')
    expect(searchSettings(items, 'finnish').map((i) => i.id)).toContain('dictionaries')
    expect(searchSettings(items, 'ollama').map((i) => i.id)).toContain('provider-p2')
    expect(searchSettings(items, 'github').map((i) => i.id)).toContain('mcp-s1')
    expect(searchSettings(items, 'bold').map((i) => i.id)).toContain('shortcut-bold')
    expect(searchSettings(items, 'whisper').map((i) => i.id)).toContain('models-voice')
    expect(searchSettings(items, 'decisions').map((i) => i.id)).toContain('models-decisions')
    expect(searchSettings(items, 'rerank').map((i) => i.id)).toContain('models-decisions')
    expect(searchSettings(items, 'git').map((i) => i.id)).toContain('git')
    expect(searchSettings(items, 'sign out').map((i) => i.id)).toContain('sign-out')
    expect(searchSettings(items, 'sync status').map((i) => i.id)).toContain('device-sync')
    expect(items.find((i) => i.id === 'sharedState')?.area).toBe('Device')
  })

  it('omits unavailable sections based on device and configuration', () => {
    const phoneItems = buildSettingsIndex(
      makeInput({
        phone: true,
        touch: true,
        git: undefined,
        session: { trusted: false, theme: 'system', ai: baseAI } as Session,
        values: { ...baseValues, ai: { enabled: false } },
      }),
    )
    expect(phoneItems.some((i) => i.area === 'Shortcuts')).toBe(false)
    expect(phoneItems.some((i) => i.id === 'dictionaries')).toBe(false)
    expect(phoneItems.some((i) => i.id === 'sharedState')).toBe(false)
    expect(phoneItems.some((i) => i.area === 'Git')).toBe(false)
    expect(phoneItems.some((i) => i.id === 'ai-enabled')).toBe(true)
    expect(phoneItems.some((i) => i.subpage === 'Models')).toBe(false)
  })

  it('ranks title matches above description/keyword hits and handles typos', () => {
    const items = buildSettingsIndex(makeInput())
    const themeHits = searchSettings(items, 'theme')
    expect(themeHits[0]?.id).toBe('theme')

    const typoHits = searchSettings(items, 'speling')
    expect(typoHits.map((i) => i.id)).toContain('spelling')
  })

  it('groups results by area and sub-page in rank order with sequential visual indices', () => {
    const items = buildSettingsIndex(makeInput())
    const results = searchSettings(items, 'search')
    const grouped = groupSettingsResults(results)
    expect(grouped.some((g) => g.key === 'AI › Search')).toBe(true)
    expect(grouped.some((g) => g.key === 'Shortcuts')).toBe(true)
    const flatIndices = grouped.flatMap((g) => g.items.map((e) => e.index))
    expect(flatIndices).toEqual(results.map((_, i) => i))
  })
})
