// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  addMCPServer,
  addProvider,
  deleteMCPServer,
  deleteProvider,
  getModels,
  getPersonal,
  testMCPServer,
  testProvider,
  updateMCPServer,
  updateProvider,
  type AIConfig,
  type Personal,
} from '../api'
import type { Session } from '../session/session'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import { giveDialogs, render } from '../ui/testingDom'
import { Settings } from './Settings'
import type { SettingsValues } from './values'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getPersonal: vi.fn(),
  getModels: vi.fn(),
  addProvider: vi.fn(),
  testProvider: vi.fn(),
  updateProvider: vi.fn(),
  deleteProvider: vi.fn(),
  addMCPServer: vi.fn(),
  testMCPServer: vi.fn(),
  updateMCPServer: vi.fn(),
  deleteMCPServer: vi.fn(),
}))
giveDialogs()

const personal: Personal = { instructions: '', remember: true, askFirst: true, logCalls: false, memories: [] }
const baseAI: AIConfig = {
  configured: true,
  canManage: true,
  endpoint: 'https://openrouter.ai',
  model: 'anthropic/claude-sonnet',
  models: { 'anthropic/claude-sonnet': [], 'p_ai::gemini-flash': [] },
  imageModel: '',
  imageModels: [],
  voiceModel: '',
  wordsModel: '',
  providers: [
    {
      id: '',
      name: 'openrouter',
      host: 'openrouter.ai',
      source: 'env',
      status: 'active',
    },
    {
      id: 'p_ai',
      name: 'aistudio',
      url: 'https://generativelanguage.googleapis.com/v1beta/openai',
      host: 'generativelanguage.googleapis.com',
      resolvedProtocol: 'gemini',
      source: 'settings',
      hasKey: true,
      status: 'active',
    },
  ],
  servers: [{ id: 'env_linear', name: 'linear', host: 'mcp.linear.app', source: 'env', status: 'active' }],
  allServers: [
    { id: 'env_linear', name: 'linear', host: 'mcp.linear.app', source: 'env', status: 'active' },
    {
      id: 'm_gh',
      name: 'github',
      url: 'https://api.githubcopilot.com/mcp/',
      host: 'api.githubcopilot.com',
      source: 'settings',
      hasKey: true,
      allow: ['get_issue'],
      status: 'active',
    },
  ],
  localHosts: ['127.0.0.1:8317'],
}

const values: SettingsValues = {
  theme: 'system',
  fontSize: 0,
  contentWidth: 'narrow',
  skinTone: '',
  revealMarkup: false,
  invisibles: false,
  spelling: true,
  shortcuts: {},
  ai: { enabled: true },
}

let page: HTMLElement
const $ = <T extends HTMLElement>(selector: string) => page.querySelector<T>(selector)!
const clickButton = async (label: string) =>
  act(async () => {
    const btn = [...page.querySelectorAll('button')].find((b) =>
      (b.ariaLabel ?? b.textContent ?? '').includes(label),
    )
    expect(btn, `button "${label}"`).toBeTruthy()
    btn!.click()
  })

/** Answers the question that is open. */
const answer = async (name: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('dialog footer button')]
      .find((b) => b.textContent === name)!
      .click(),
  )

function type(field: HTMLInputElement, text: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function open(ai: AIConfig = baseAI, onModels = vi.fn()) {
  const shown = await render(
    <Settings
      session={{ trusted: false, theme: 'system', ai } as Session}
      values={values}
      dictionaries={{ watch: () => () => {}, list: [] } as unknown as OwnDictionaries}
      onModels={onModels}
      git={{ status: undefined, stuck: false, show: () => {}, refresh: async () => {} }}
      sync={{
        status: 'Synced',
        pending: 0,
        online: true,
        expired: false,
        error: '',
        flush: async () => {},
        sync: async () => {},
      }}
      onSignOut={() => {}}
      start="AI"
      update={() => {}}
      close={vi.fn()}
    />,
  )
  page = document.querySelector('dialog')!
  return { ...shown, onModels }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getPersonal).mockResolvedValue(personal)
  vi.mocked(getModels).mockResolvedValue({
    config: baseAI,
    models: [
      {
        id: 'anthropic/claude-sonnet',
        providerId: '',
        provider: 'openrouter',
        chat: true,
        image: false,
        voice: false,
      },
      {
        id: 'p_ai::gemini-flash',
        providerId: 'p_ai',
        provider: 'aistudio',
        chat: true,
        image: false,
        voice: false,
      },
    ],
  })
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }))
})

it('navigates into Providers sub-page, adds a provider with password, and demands password only on URL change', async () => {
  const onModels = vi.fn()
  vi.mocked(addProvider).mockResolvedValue(baseAI)
  vi.mocked(updateProvider).mockResolvedValue(baseAI)
  vi.mocked(deleteProvider).mockResolvedValue(baseAI)
  await open(baseAI, onModels)

  expect(page.textContent).toContain('Providers')
  expect(page.textContent).toContain('2 active')
  await clickButton('Providers')
  expect($('.dialog-body h2').textContent).toBe('Providers')
  expect(page.textContent).toContain('From server')
  expect(page.textContent).toContain('SECRETS_KEY_FILE')

  // Add provider form
  await clickButton('Add AI provider')
  await type($<HTMLInputElement>('[aria-label="Provider name"]'), 'proxy')
  await type($<HTMLInputElement>('[aria-label="Provider API key"]'), 'sk-local')
  await type($<HTMLInputElement>('[aria-label="Provider API address"]'), 'http://127.0.0.1:8317/v1')
  await type($<HTMLInputElement>('[aria-label="Folio password"]'), 'owner-pw')
  await act(async () => $('form button[type=submit]').click())
  expect(addProvider).toHaveBeenCalledWith({
    name: 'proxy',
    url: 'http://127.0.0.1:8317/v1',
    key: 'sk-local',
    password: 'owner-pw',
  })
  expect(onModels).toHaveBeenCalledWith(baseAI)

  // Expand aistudio: renaming needs no password; changing address reveals password field
  await clickButton('aistudio')
  expect(page.querySelector('[aria-label="Folio password to update aistudio"]')).toBeNull()
  await type($<HTMLInputElement>('[aria-label="Name of aistudio"]'), 'google')
  expect(page.querySelector('[aria-label="Folio password to update aistudio"]')).toBeNull()
  await type($<HTMLInputElement>('[aria-label="API address of aistudio"]'), 'https://other.example/v1')
  expect(page.querySelector('[aria-label="Folio password to update aistudio"]')).not.toBeNull()
  await type($<HTMLInputElement>('[aria-label="API key of aistudio"]'), 'new-key')
  await type($<HTMLInputElement>('[aria-label="Folio password to update aistudio"]'), 'owner-pw')
  await act(async () => $('form button[type=submit]').click())
  expect(updateProvider).toHaveBeenCalledWith('p_ai', {
    name: 'google',
    url: 'https://other.example/v1',
    key: 'new-key',
    password: 'owner-pw',
  })

  // Remove provider
  await clickButton('Remove aistudio')
  await answer('Cancel')
  expect(deleteProvider).not.toHaveBeenCalled()
  await clickButton('Remove aistudio')
  await answer('Remove')
  expect(deleteProvider).toHaveBeenCalledWith('p_ai')
})

it('shows attention state for duplicate or missing-key providers and manages MCP servers', async () => {
  vi.mocked(addMCPServer).mockResolvedValue(baseAI)
  vi.mocked(updateMCPServer).mockResolvedValue(baseAI)
  vi.mocked(deleteMCPServer).mockResolvedValue(baseAI)
  const brokenAI: AIConfig = {
    ...baseAI,
    providers: [
      ...baseAI.providers!,
      {
        id: 'p_dup',
        name: 'openrouter',
        url: 'https://openrouter.ai/api/v1',
        host: 'openrouter.ai',
        source: 'settings',
        status: 'duplicate',
        issue: 'Turned off because the server environment also defines openrouter.',
      },
    ],
  }
  await open(brokenAI)
  expect(page.textContent).toContain('1 needs attention')
  expect(page.querySelector('nav [aria-label="AI connection needs attention"]')).not.toBeNull()

  await clickButton('MCP servers')
  expect($('.dialog-body h2').textContent).toBe('MCP servers')
  expect(page.textContent).toContain('@linear')
  expect(page.textContent).toContain('@github')

  // Add MCP server
  await clickButton('Add MCP server')
  await type($<HTMLInputElement>('[aria-label="MCP server name"]'), 'docs')
  await type($<HTMLInputElement>('[aria-label="MCP server URL"]'), 'https://docs.example/mcp')
  await type($<HTMLInputElement>('[aria-label="Folio password"]'), 'owner-pw')
  await act(async () => $('form button[type=submit]').click())
  expect(addMCPServer).toHaveBeenCalledWith({
    name: 'docs',
    url: 'https://docs.example/mcp',
    token: '',
    header: '',
    allow: [],
    password: 'owner-pw',
  })

  // Expand github: changing allow list requires password
  await clickButton('@github')
  expect(page.querySelector('[aria-label="Folio password to update github"]')).toBeNull()
  await type($<HTMLInputElement>('[aria-label="Tools allowed for github"]'), 'get_issue, create_pr')
  expect(page.querySelector('[aria-label="Folio password to update github"]')).not.toBeNull()
  await type($<HTMLInputElement>('[aria-label="Folio password to update github"]'), 'owner-pw')
  await act(async () => $('form button[type=submit]').click())
  expect(updateMCPServer).toHaveBeenCalledWith('m_gh', {
    name: 'github',
    url: 'https://api.githubcopilot.com/mcp/',
    token: '',
    header: '',
    allow: ['get_issue', 'create_pr'],
    password: 'owner-pw',
  })

  await clickButton('Remove github')
  expect(deleteMCPServer).not.toHaveBeenCalled()
  await answer('Remove')
  expect(deleteMCPServer).toHaveBeenCalledWith('m_gh')
})

it('removes the token of a server, and keeps what is typed in its form', async () => {
  vi.mocked(updateMCPServer).mockResolvedValue(baseAI)
  await open()
  await clickButton('MCP servers')
  await clickButton('@github')
  await type($<HTMLInputElement>('[aria-label="Name of github"]'), 'gh')
  await clickButton('Remove token of github')
  const github = baseAI.allServers!.find((s) => s.name === 'github')!
  expect(updateMCPServer).toHaveBeenCalledExactlyOnceWith('m_gh', {
    name: 'github',
    url: github.url,
    header: github.header,
    allow: github.allow,
    clearToken: true,
  })
  expect($<HTMLInputElement>('[aria-label="Name of github"]').value).toBe('gh')
})

it('closes only the inline add form on Escape', async () => {
  await open(baseAI)
  await clickButton('Providers')
  await clickButton('Add AI provider')
  expect(page.querySelector('form.is-inline')).not.toBeNull()
  await act(async () => {
    page
      .querySelector('[aria-label="Provider name"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(page.querySelector('form.is-inline')).toBeNull()
  expect($('.dialog-body h2').textContent).toBe('Providers')
})

it.each([
  [1, '1 needs attention'],
  [2, '2 need attention'],
])('says how many providers need attention (%i)', async (count, text) => {
  const broken = { ...baseAI.providers![1], status: 'key_missing' as const }
  const providers = Array.from({ length: count }, (_, i) => ({ ...broken, id: `p${i}` }))
  await open({ ...baseAI, providers })
  const row = [...page.querySelectorAll('.settings-more')].find((b) => b.textContent.startsWith('Providers'))!
  expect(row.querySelector('.settings-more-status')!.textContent).toBe(text)
})

it('leaves out how to add the first one while its form is open', async () => {
  await open({ ...baseAI, providers: [], servers: [], allServers: [] })
  for (const [area, add] of [
    ['Providers', 'Add AI provider'],
    ['MCP servers', 'Add MCP server'],
  ]) {
    await clickButton(area)
    expect($('.conn-empty').textContent).toContain('Click +')
    await clickButton(add)
    expect($('form.is-inline')).not.toBeNull()
    expect($('.conn-empty')).toBeNull()
    await clickButton('Cancel')
    expect($('.conn-empty').textContent).toContain('Click +')
    await clickButton('Back')
  }
})

it('has the focus on the button for a new one after a provider or server is removed', async () => {
  await open()
  for (const [area, remove, add, request] of [
    ['Providers', 'Remove aistudio', 'Add AI provider', deleteProvider],
    ['MCP servers', 'Remove github', 'Add MCP server', deleteMCPServer],
  ] as const) {
    vi.mocked(request).mockResolvedValue(baseAI)
    await clickButton(area)
    await clickButton(remove)
    await answer('Remove')
    expect(document.activeElement!.ariaLabel).toBe(add)
    await clickButton('Back')
  }
})

it('closes only an opened provider or server on Escape, and drops what was typed', async () => {
  await open(baseAI)
  for (const [area, row, name] of [
    ['Providers', 'aistudio', 'Name of aistudio'],
    ['MCP servers', '@github', 'Name of github'],
  ]) {
    await clickButton(area)
    const trigger = [...page.querySelectorAll<HTMLElement>('.settings-unfold')].find((b) =>
      b.textContent.startsWith(row),
    )!
    await act(async () => trigger.click())
    await type($<HTMLInputElement>(`[aria-label="${name}"]`), 'other')
    // What isn't taken here goes back a page, or closes the dialog in the browser.
    const escape = async (from: HTMLElement) => {
      const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      await act(async () => void from.dispatchEvent(key))
      return key.defaultPrevented
    }
    expect(await escape($(`[aria-label="${name}"]`))).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
    expect($('.dialog-body h2').textContent).toBe(area)
    await act(async () => trigger.click())
    expect($<HTMLInputElement>(`[aria-label="${name}"]`).value).not.toBe('other')
    // The focus is still on its row after a click.
    expect(await escape(trigger)).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect($('.dialog-body h2').textContent).toBe(area)
    await clickButton('Back')
  }
})

it('gates MCP + on canManage and requires token when key_missing', async () => {
  await open({
    ...baseAI,
    canManage: false,
    providers: [],
    allServers: [
      {
        id: 'm_bad',
        name: 'broken',
        url: 'https://broken.example/mcp',
        host: 'broken.example',
        source: 'settings',
        hasKey: true,
        status: 'key_missing',
      },
    ],
  })
  await clickButton('Providers')
  expect(page.textContent).toContain('No AI providers configured.')
  expect(page.textContent).not.toContain('Click +')
  await clickButton('Back')
  await clickButton('MCP servers')
  expect(page.querySelector('[aria-label="Add MCP server"]')).toBeNull()
  const tokenInput = $<HTMLInputElement>('[aria-label="Token of broken"]')
  expect(tokenInput.required).toBe(true)
})

it('tests providers and MCP servers from rows and inside forms, clearing stale status on edit', async () => {
  vi.mocked(testProvider).mockResolvedValueOnce({ ok: true, count: 42, latencyMs: 280 })
  vi.mocked(testProvider).mockResolvedValueOnce({ ok: false, error: 'HTTP 401' })
  vi.mocked(testMCPServer).mockResolvedValueOnce({ ok: true, count: 8, latencyMs: 190 })
  vi.mocked(testMCPServer).mockResolvedValueOnce({ ok: true, count: 3, latencyMs: 95 })

  await open(baseAI)
  await clickButton('Providers')
  await clickButton('Test openrouter')
  expect(testProvider).toHaveBeenCalledWith({ id: '' })
  expect(page.textContent).toContain('Connected · 42 models · 280 ms')

  // In-form test in Add provider
  await clickButton('Add AI provider')
  await type($<HTMLInputElement>('[aria-label="Provider API address"]'), 'https://api.example/v1')
  await type($<HTMLInputElement>('[aria-label="Provider API key"]'), 'sk-test')
  await type($<HTMLInputElement>('[aria-label="Folio password"]'), 'owner-pw')
  await act(async () => $('.conn-test-btn').click())
  expect(testProvider).toHaveBeenLastCalledWith({
    url: 'https://api.example/v1',
    key: 'sk-test',
    password: 'owner-pw',
  })
  expect(page.textContent).toContain('HTTP 401')
  await type($<HTMLInputElement>('[aria-label="Provider API key"]'), 'sk-fixed')
  expect(page.textContent).not.toContain('HTTP 401')

  await clickButton('Back')
  await clickButton('MCP servers')
  await clickButton('Test @linear')
  expect(testMCPServer).toHaveBeenCalledWith({ id: 'env_linear', name: 'linear' })
  expect(page.textContent).toContain('Connected · 8 tools · 190 ms')

  await clickButton('@github')
  await act(async () => $('.conn-test-btn').click())
  expect(testMCPServer).toHaveBeenLastCalledWith({ id: 'm_gh' })
  expect(page.textContent).toContain('Connected · 3 tools · 95 ms')
})

it('auto-detects provider protocol from URL and supports a quiet override', async () => {
  vi.mocked(addProvider).mockResolvedValue(baseAI)
  vi.mocked(testProvider).mockResolvedValue({ ok: true, count: 5, latencyMs: 120 })
  vi.mocked(updateProvider).mockResolvedValue(baseAI)
  await open(baseAI)
  await clickButton('Providers')

  // Active row shows quiet Gemini badge for aistudio, without duplicating openrouter's name
  expect(page.textContent).toContain('Gemini')
  expect(page.textContent).not.toContain('OpenRouter')

  // Live auto-detection in Add provider form
  await clickButton('Add AI provider')
  const urlInput = $<HTMLInputElement>('[aria-label="Provider API address"]')
  await type(urlInput, 'https://api.anthropic.com')
  expect(page.textContent).toContain('Detected: Anthropic (native)')
  await type(urlInput, 'https://generativelanguage.googleapis.com/v1beta/openai')
  expect(page.textContent).toContain('Detected: Google Gemini (native)')
  await type(urlInput, 'http://127.0.0.1:8317/v1')
  expect(page.textContent).toContain('Detected: OpenAI-compatible')

  // Reveal override via Change and pick Anthropic for a custom proxy
  await clickButton('Change')
  await clickButton('Provider protocol')
  await act(async () => {
    const opt = [...document.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes('Anthropic (native)'),
    ) as HTMLElement
    expect(opt).toBeTruthy()
    opt.click()
  })
  expect(page.textContent).toContain('Protocol: Anthropic (native)')

  await type($<HTMLInputElement>('[aria-label="Provider name"]'), 'proxy-claude')
  await type($<HTMLInputElement>('[aria-label="Provider API key"]'), 'sk-ant-proxy')
  await type($<HTMLInputElement>('[aria-label="Folio password"]'), 'owner-pw')
  await act(async () => $('.conn-test-btn').click())
  expect(testProvider).toHaveBeenLastCalledWith({
    url: 'http://127.0.0.1:8317/v1',
    protocol: 'anthropic',
    key: 'sk-ant-proxy',
    password: 'owner-pw',
  })
  await act(async () => $('form button[type=submit]').click())
  expect(addProvider).toHaveBeenLastCalledWith({
    name: 'proxy-claude',
    url: 'http://127.0.0.1:8317/v1',
    protocol: 'anthropic',
    key: 'sk-ant-proxy',
    password: 'owner-pw',
  })
})

it('asks for a key only where a provider needs one', async () => {
  vi.mocked(testProvider).mockResolvedValue({ ok: true, count: 5, latencyMs: 120 })
  vi.mocked(updateProvider).mockResolvedValue(baseAI)
  await open({
    ...baseAI,
    providers: [
      ...baseAI.providers!,
      {
        id: 'p_local',
        name: 'llama',
        url: 'http://127.0.0.1:8317/v1',
        host: '127.0.0.1:8317',
        source: 'settings',
        local: true,
        status: 'active',
      },
    ],
  })
  await clickButton('Providers')

  // One that never had a key doesn't say that there is one.
  await clickButton('llama')
  const local = $<HTMLInputElement>('[aria-label="API key of llama"]')
  expect(local.placeholder).toBe('Optional for local server')
  expect(local.closest('label')!.textContent).toContain('API key (optional for local)')
  await clickButton('llama')

  await clickButton('aistudio')
  const key = $<HTMLInputElement>('[aria-label="API key of aistudio"]')
  expect(key.placeholder).toContain('(saved)')
  const address = $<HTMLInputElement>('[aria-label="API address of aistudio"]')
  await type(address, 'https://other.example/v1')
  expect(key.required).toBe(true)
  expect(page.querySelector('.conn-notice')!.textContent).toContain(
    'Enter the new key and your Folio password.',
  )
  // The saved key stays behind when the provider moves to a local server.
  await type(address, 'http://127.0.0.1:8317/v1')
  expect(key.required).toBe(false)
  expect(key.placeholder).toBe('Optional for local server')
  expect(page.querySelector('.conn-notice')!.textContent).toContain(
    'deletes the stored API key and clears saved models for this provider. Enter',
  )
  expect(page.querySelector('.conn-notice')!.textContent).toContain('Enter your Folio password.')
  await act(async () => $('.conn-test-btn').click())
  expect(page.textContent).toContain('Enter your Folio password to test the changed address.')
  await type($<HTMLInputElement>('[aria-label="Folio password to update aistudio"]'), 'owner-pw')
  await act(async () => $('.conn-test-btn').click())
  const moved = { url: 'http://127.0.0.1:8317/v1', key: '', password: 'owner-pw' }
  expect(testProvider).toHaveBeenLastCalledWith({ id: 'p_ai', ...moved })
  await act(async () => $('form button[type=submit]').click())
  expect(updateProvider).toHaveBeenLastCalledWith('p_ai', { name: 'aistudio', ...moved })
})

it('ignores a stale connection test result when the address changes while testing', async () => {
  let finishProviderTest!: (value: { ok: boolean; count: number; latencyMs: number }) => void
  vi.mocked(testProvider).mockReturnValueOnce(new Promise((resolve) => (finishProviderTest = resolve)))
  let finishServerTest!: (value: { ok: boolean; count: number; latencyMs: number }) => void
  vi.mocked(testMCPServer).mockReturnValueOnce(new Promise((resolve) => (finishServerTest = resolve)))

  await open(baseAI)
  await clickButton('Providers')
  await clickButton('Add AI provider')
  await type($<HTMLInputElement>('[aria-label="Provider API address"]'), 'https://first.example/v1')
  await type($<HTMLInputElement>('[aria-label="Provider API key"]'), 'sk-1')
  await type($<HTMLInputElement>('[aria-label="Folio password"]'), 'owner-pw')
  await act(async () => $('.conn-test-btn').click())
  expect(page.textContent).toContain('Testing…')

  // Change address while test is in flight, then let old test finish.
  await type($<HTMLInputElement>('[aria-label="Provider API address"]'), 'https://second.example/v1')
  await act(async () => {
    finishProviderTest({ ok: true, count: 12, latencyMs: 40 })
  })
  expect(page.textContent).not.toContain('Connected · 12 models')

  await clickButton('Back')
  await clickButton('MCP servers')
  await clickButton('Add MCP server')
  await type($<HTMLInputElement>('[aria-label="MCP server URL"]'), 'https://first-mcp.example/mcp')
  await type($<HTMLInputElement>('[aria-label="Folio password"]'), 'owner-pw')
  await act(async () => $('.conn-test-btn').click())
  await type($<HTMLInputElement>('[aria-label="MCP server URL"]'), 'https://second-mcp.example/mcp')
  await act(async () => {
    finishServerTest({ ok: true, count: 5, latencyMs: 30 })
  })
  expect(page.textContent).not.toContain('Connected · 5 tools')
})

it('shows MCP server tools, toggles allow-list entries, and updates tools on Test', async () => {
  const aiWithTools: AIConfig = {
    ...baseAI,
    allServers: [
      {
        id: 'env_linear',
        name: 'linear',
        host: 'mcp.linear.app',
        source: 'env',
        status: 'active',
        tools: [
          { name: 'list_issues', description: 'List issues in a team.', readOnly: true },
          { name: 'create_issue', description: 'Create a new issue.' },
        ],
      },
      {
        id: 'm_gh',
        name: 'github',
        url: 'https://api.githubcopilot.com/mcp/',
        host: 'api.githubcopilot.com',
        source: 'settings',
        hasKey: true,
        allow: ['create_comment'],
        status: 'active',
        tools: [
          { name: 'get_issue', description: 'Fetch a GitHub issue.', readOnly: true },
          { name: 'create_comment', description: 'Post a comment.' },
          { name: 'create_pr', description: 'Open a pull request.' },
        ],
      },
    ],
  }
  const onModels = vi.fn()
  await open(aiWithTools, onModels)
  await clickButton('MCP servers')

  // Env row shows tool count button and unfolds read-only tool list
  expect(page.textContent).toContain('2 tools')
  await clickButton('Tools of @linear')
  expect(page.textContent).toContain('list_issues')
  expect(page.textContent).toContain('List issues in a team.')
  expect(page.textContent).toContain('create_issue')
  expect(page.querySelector('[aria-label="Allow create_issue without asking"]')).toBeNull()

  // Row test updates tools via onModels
  const freshLinear = [
    { name: 'list_issues', description: 'List issues in a team.', readOnly: true },
    { name: 'create_issue', description: 'Create a new issue.' },
    { name: 'add_comment', description: 'Add a comment.' },
  ]
  vi.mocked(testMCPServer).mockResolvedValueOnce({
    ok: true,
    count: 3,
    latencyMs: 90,
    tools: freshLinear,
  })
  await clickButton('Test @linear')
  expect(onModels).toHaveBeenLastCalledWith(
    expect.objectContaining({
      allServers: expect.arrayContaining([expect.objectContaining({ id: 'env_linear', tools: freshLinear })]),
    }),
  )

  // Editable row: shows count tag when collapsed, and clicking a tool toggles Allow without asking
  expect(page.textContent).toContain('3 tools')
  await clickButton('@github')
  await clickButton('Tools (3)')
  expect(page.textContent).toContain('get_issue')
  expect(page.textContent).toContain('Read-only')
  await clickButton('Allow create_pr without asking')
  expect($<HTMLInputElement>('[aria-label="Tools allowed for github"]').value).toBe(
    'create_comment, create_pr',
  )
  // Password field appears because allow list changed
  expect(page.querySelector('[aria-label="Folio password to update github"]')).not.toBeNull()

  // Clicking Test inside the Add MCP server form shows discovered tools and toggles allow
  await clickButton('Add MCP server')
  await type($<HTMLInputElement>('[aria-label="MCP server URL"]'), 'https://docs.example/mcp')
  await type($<HTMLInputElement>('[aria-label="Folio password"]'), 'owner-pw')
  vi.mocked(testMCPServer).mockResolvedValueOnce({
    ok: true,
    count: 2,
    latencyMs: 75,
    tools: [
      { name: 'search_docs', description: 'Search documentation.', readOnly: true },
      { name: 'publish_page', description: 'Publish a draft page.' },
    ],
  })
  await act(async () => $('form.is-inline .conn-test-btn').click())
  expect(page.textContent).toContain('search_docs')
  expect(page.textContent).toContain('publish_page')
  await clickButton('Allow publish_page without asking')
  expect($<HTMLInputElement>('[aria-label="Tools allowed without asking"]').value).toBe('publish_page')
  // Editing the URL clears discovered tools
  await type($<HTMLInputElement>('[aria-label="MCP server URL"]'), 'https://other.example/mcp')
  expect(page.textContent).not.toContain('publish_page')
})
