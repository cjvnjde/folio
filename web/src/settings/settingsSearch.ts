import type { Dictionary, GitStatus } from '../api'
import { demo } from '../lib/demo'
import { folded } from '../lib/text'
import { shortModelName } from '../lib/modelName'
import { release } from '../lib/release'
import type { Session } from '../session/session'
import { languagesToCheck } from '../spelling/dictionaries'
import { WordSearch } from '../sync/wordSearch'
import { stateShared } from '../sync/appState'
import { commands, groups, keysOf } from '../ui/commands'
import { keys } from '../ui/shortcuts'
import type { AISubpage, AreaName } from './areas'
import { memoryState, themes, webSearchState, widths } from './choices'
import type { SettingsValues } from './values'

export interface SettingItem {
  /** Matches `data-setting-id` on the target element inside its page. */
  id: string
  /** Target element to highlight when `id` is currently hidden (e.g. spelling off). */
  fallbackId?: string
  area: AreaName
  subpage?: AISubpage
  title: string
  description: string
  keywords: string
  /** Quiet current value or state shown at the right edge of the result row. */
  status?: string
  /** Individual keyboard shortcut entries sort below core settings on a tie. */
  isShortcut?: boolean
}

export interface SearchIndexInput {
  session: Session
  values: SettingsValues
  dictionaries: readonly Dictionary[]
  git?: GitStatus
  gitStuck: boolean
  deployed?: string
  syncStatus?: string
  touch: boolean
  phone: boolean
  remember?: boolean
  memoryCount?: number
  /** Whether this browser can show notifications. */
  canNotify: boolean
}

/** Builds the list of searchable settings that apply to the current device and configuration. */
export function buildSettingsIndex({
  session,
  values,
  dictionaries,
  git,
  gitStuck,
  deployed,
  syncStatus,
  touch,
  phone,
  remember,
  memoryCount,
  canNotify,
}: SearchIndexInput): SettingItem[] {
  const items: SettingItem[] = []
  const theme = values.theme ?? session.theme

  // Appearance
  items.push(
    {
      id: 'theme',
      area: 'Appearance',
      title: 'Theme',
      description: 'System, Light, or Dark appearance',
      keywords: 'appearance color scheme dark mode light mode system',
      status: themes.find(({ value }) => value === theme)?.label,
    },
    {
      id: 'fontSize',
      area: 'Appearance',
      title: 'Editor font size',
      description: 'Text size in notes',
      keywords: 'appearance text size typography zoom px',
      status: values.fontSize ? `${values.fontSize} px` : 'Default',
    },
    {
      id: 'contentWidth',
      area: 'Appearance',
      title: 'Content width',
      description: 'Narrow, Medium, or Wide note column',
      keywords: 'appearance page width measure line length layout narrow medium wide',
      status: widths.find(({ value }) => value === values.contentWidth)?.label,
    },
    {
      id: 'skinTone',
      area: 'Appearance',
      title: 'Emoji skin tone',
      description: 'Default skin tone for emoji icons',
      keywords: 'appearance emoji tone reaction',
      status: values.skinTone ? values.skinTone[0].toUpperCase() + values.skinTone.slice(1) : 'Default',
    },
  )

  // Editor
  const spellingLangs = languagesToCheck(values.spellingLanguages, dictionaries)
  items.push(
    {
      id: 'revealMarkup',
      area: 'Editor',
      title: 'Reveal Markdown on focus',
      description: 'Show the Markdown around the caret, such as the stars of bold text',
      keywords: 'syntax markup live preview raw caret source formatting',
      status: values.revealMarkup ? 'On' : 'Off',
    },
    {
      id: 'invisibles',
      area: 'Editor',
      title: 'Show invisible characters',
      description: 'Mark spaces, tabs, line breaks and non-breaking or zero-width spaces',
      keywords: 'whitespace spaces tabs line breaks non-breaking zero-width',
      status: values.invisibles ? 'On' : 'Off',
    },
    {
      id: 'spelling',
      area: 'Editor',
      title: 'Check spelling',
      description: 'Underline words that may be wrong',
      keywords: 'spellcheck spell check typos underline dictionary',
      status: values.spelling ? 'On' : 'Off',
    },
  )
  if (!touch) {
    items.push(
      {
        id: 'spellingLanguages',
        fallbackId: 'spelling',
        area: 'Editor',
        title: 'Languages to check',
        description: 'Languages and dictionaries used for spell check',
        keywords: `spellcheck spelling locale language english ${dictionaries.map((d) => d.name).join(' ')}`,
        status: !values.spelling
          ? 'Spelling off'
          : spellingLangs.length
            ? `${spellingLangs.length} selected`
            : 'Browser',
      },
      {
        id: 'dictionaries',
        fallbackId: 'spelling',
        area: 'Editor',
        title: 'Your dictionaries',
        description: 'Upload .aff and .dic Hunspell dictionaries for other languages',
        keywords: `hunspell upload custom dictionary spellcheck aff dic ${dictionaries.map((d) => d.name).join(' ')}`,
        status: !values.spelling
          ? 'Spelling off'
          : dictionaries.length
            ? `${dictionaries.length} uploaded`
            : 'None',
      },
    )
  }

  // Shortcuts
  if (!phone) {
    const changed = Object.keys(values.shortcuts).length
    items.push({
      id: 'shortcuts',
      area: 'Shortcuts',
      title: 'Keyboard shortcuts',
      description: 'Customize keys for app, text, and block commands',
      keywords: 'shortcuts hotkeys keybindings keys commands',
      status: changed ? `${changed} changed` : 'Default',
    })
    for (const group of groups) {
      for (const id of group.ids) {
        const command = commands[id]
        const combos = keysOf(id, values.shortcuts)
        const formatted = combos.map((combo) => keys(combo))
        items.push({
          id: `shortcut-${id}`,
          area: 'Shortcuts',
          title: command.name,
          description: `${group.name} shortcut`,
          keywords: `shortcut keyboard keybinding hotkey ${group.name} ${formatted.join(' ')} ${combos.join(' ')}`,
          status: formatted.join(', ') || 'None',
          isShortcut: true,
        })
      }
    }
  }

  // AI
  if (!demo) {
    const config = session.ai
    const providers = config.providers ?? []
    const servers = config.allServers ?? config.servers ?? []
    const showConnections = config.canManage || providers.length > 0 || servers.length > 0
    items.push({
      id: 'ai-enabled',
      area: 'AI',
      title: 'Enable AI features',
      description: 'Turn the assistant, chats, and AI features on or off',
      keywords: 'assistant artificial intelligence disable off comments privacy',
      status: values.ai.enabled ? 'On' : 'Off',
    })
    if (values.ai.enabled) {
      if (config.configured) {
        const chatIds = Object.keys(config.models)
        const chatNames = chatIds.map(shortModelName).join(' ')
        const pictureNames = config.imageModels.map(shortModelName).join(' ')
        const voiceName = config.voiceModel ? shortModelName(config.voiceModel) : ''
        const decisionName = config.decisionModel ? shortModelName(config.decisionModel) : ''
        const wordsName = config.wordsModel ? shortModelName(config.wordsModel) : ''
        items.push(
          {
            id: 'models-chat',
            area: 'AI',
            subpage: 'Models',
            title: 'Chat models',
            description: 'Default model, thinking levels, pricing, and Advanced / Cheap roles',
            keywords: `models llm default effort thinking reasoning cost price roles advanced cheap ${chatNames} ${chatIds.join(' ')}`,
            status: config.model ? shortModelName(config.model) : `${chatIds.length} enabled`,
          },
          {
            id: 'models-pictures',
            area: 'AI',
            subpage: 'Models',
            title: 'Pictures',
            description: 'Models for generating and editing images',
            keywords: `models image generation draw pictures ${pictureNames} ${config.imageModels.join(' ')}`,
            status: config.imageModels.length ? `${config.imageModels.length} enabled` : 'Off',
          },
          {
            id: 'models-voice',
            area: 'AI',
            subpage: 'Models',
            title: 'Voice',
            description: 'Model for transcribing voice notes and dictation',
            keywords: `models audio transcription dictation speech microphone ${voiceName} ${config.voiceModel}`,
            status: voiceName || 'Off',
          },
          {
            id: 'models-decisions',
            area: 'AI',
            subpage: 'Models',
            title: 'Decisions',
            description: 'Rerank search results, check cited claims, auto-load skills, and screen notes',
            keywords: `models decision rerank claims sources verify skills routing screen bulk ${decisionName} ${config.decisionModel ?? ''}`,
            status: decisionName || 'Off',
          },
          {
            id: 'models-words',
            area: 'AI',
            subpage: 'Models',
            title: 'Suggested words',
            description: 'Inline next-word completions as you write',
            keywords: `models autocomplete ghost text tab next words completion ${wordsName} ${config.wordsModel}`,
            status: wordsName || 'Off',
          },
        )
      }
      if (showConnections) {
        items.push({
          id: 'providers',
          area: 'AI',
          subpage: 'Providers',
          title: 'Providers',
          description: 'OpenRouter, AI Studio, OpenAI, Anthropic, Gemini, local proxies',
          keywords:
            'ai provider api key endpoint url protocol openrouter openai anthropic gemini ollama local',
          status: providers.length ? `${providers.length} configured` : 'None yet',
        })
        for (const p of providers) {
          items.push({
            id: `provider-${p.id || 'env-default'}`,
            fallbackId: 'providers',
            area: 'AI',
            subpage: 'Providers',
            title: p.name,
            description: p.host ? `${p.host} · AI provider` : 'AI provider',
            keywords: `provider api key endpoint ${p.host} ${p.protocol ?? ''} ${p.resolvedProtocol ?? ''}`,
            status: p.status && p.status !== 'active' ? 'Needs attention' : 'Active',
          })
        }
        items.push({
          id: 'mcp-servers',
          area: 'AI',
          subpage: 'MCP servers',
          title: 'MCP servers',
          description: 'External tools mentioned with @ in chat',
          keywords: 'mcp server tools external token auth header allow without asking',
          status: servers.length ? `${servers.length} configured` : 'None yet',
        })
        for (const s of servers) {
          items.push({
            id: `mcp-${s.id || s.name}`,
            fallbackId: 'mcp-servers',
            area: 'AI',
            subpage: 'MCP servers',
            title: `@${s.name}`,
            description: s.host ? `${s.host} · MCP server` : 'MCP server',
            keywords: `mcp server tool ${s.name} ${s.host}`,
            status: s.status && s.status !== 'active' ? 'Needs attention' : 'Active',
          })
        }
        const s = config.search
        items.push(
          {
            id: 'search-web',
            area: 'AI',
            subpage: 'Search',
            title: 'Web search provider',
            description: 'Auto, Brave Search, SearXNG, Tavily, Exa, or OpenRouter',
            keywords: 'search internet web_search brave searxng tavily exa openrouter engine mode api key',
            status: s ? webSearchState(s) : 'Auto',
          },
          {
            id: 'search-papers',
            area: 'AI',
            subpage: 'Search',
            title: 'Search scientific papers',
            description: 'OpenAlex, Crossref, PubMed, arXiv and optional Semantic Scholar keys',
            keywords:
              'search academic literature research papers openalex semantic scholar arxiv pubmed crossref',
            status: s ? (s.papersEnabled ? 'On' : 'Off') : 'On',
          },
          {
            id: 'search-vault',
            area: 'AI',
            subpage: 'Search',
            title: 'Vault and semantic search',
            description: 'Offline notes + PDFs index, semantic embedding model, and re-indexing',
            keywords:
              'search vault semantic embeddings vector hybrid offline index pdf reindex ollama llama-server',
            status: s?.semanticModel ? shortModelName(s.semanticModel) : 'Offline only',
          },
        )
      }
      if (config.configured) {
        items.push(
          {
            id: 'ai-instructions',
            area: 'AI',
            title: 'Instructions',
            description: 'What the assistant should always follow',
            keywords: 'assistant system prompt custom instructions rules preferences',
          },
          {
            id: 'ai-ask-first',
            area: 'AI',
            title: 'Work without asking',
            description: 'Change things in MCP servers and turn on automations by itself',
            keywords: 'assistant confirm permission automations scheduled tasks mcp ask first',
          },
          {
            id: 'ai-log-calls',
            area: 'AI',
            title: 'Log AI calls',
            description: 'Save full AI provider requests and responses for debugging over MCP',
            keywords: 'debug logging logs provider requests responses trace mcp inspect',
          },
        )
        if (session.trusted && canNotify) {
          items.push({
            id: 'ai-notifications',
            area: 'AI',
            title: 'Notifications on this device',
            description: 'Tells you when an answer is ready or the assistant has a question',
            keywords: 'push notifications alerts bell background',
          })
        }
        items.push({
          id: 'ai-memory',
          area: 'AI',
          subpage: 'Memory',
          title: 'Memory',
          description: 'What the assistant remembers about you across chats',
          keywords: 'remember memories facts forget personal assistant',
          status: remember === undefined ? undefined : memoryState(remember, memoryCount ?? 0),
        })
      }
    }
  }

  // Git
  if (git) {
    items.push({
      id: 'git',
      area: 'Git',
      title: 'Git sync and backup',
      description:
        git.mode === 'local'
          ? 'Record your notes in a Git repository on the server'
          : git.mode === 'backup'
            ? 'Copy your notes to a remote Git repository'
            : 'Sync your notes with a remote Git repository in both directions',
      keywords: `git repository remote branch checkpoint backup sync push commit gitignore left out ${git.remote} ${git.remoteBranch}`,
      status: gitStuck ? 'Needs attention' : git.mode,
    })
  }

  // Device
  if (!demo) {
    items.push({
      id: 'device-sync',
      area: 'Device',
      title: 'Sync status',
      description: 'Check connection status and sync changes on this device',
      keywords: 'sync cloud offline pending save server device retry',
      status: syncStatus,
    })
    if (session.trusted) {
      const shared = stateShared()
      items.push({
        id: 'sharedState',
        area: 'Device',
        title: 'Sync view and settings',
        description: 'Keep open folders, panels, reading positions and settings the same across devices',
        keywords: 'devices cross-device sync state layout panels reading positions',
        status: shared ? 'On' : 'Off',
      })
    }
    items.push({
      id: 'sign-out',
      area: 'Device',
      title: 'Sign out',
      description: 'End your session on this browser',
      keywords: 'sign out logout log out exit leave session account device',
    })
  }

  // About
  items.push({
    id: 'about',
    area: 'About',
    title: 'About Folio',
    description: 'Version, deployed build, and reloading updates',
    keywords: `about version release build deployed reload update ${release}`,
    status: deployed ? 'Update ready' : release,
  })

  return items
}

/** Searches settings with typo tolerance, preferring title matches over description/keyword hits. */
export function searchSettings(items: readonly SettingItem[], query: string): SettingItem[] {
  const trimmed = folded(query).trim()
  if (!trimmed) return []
  const words = new WordSearch(query)
  const scored: { item: SettingItem; tier: number; rank: number; order: number }[] = []

  items.forEach((item, order) => {
    const path = item.subpage ? `${item.area} ${item.subpage}` : item.area
    const titleFold = folded(item.title)
    const inTitle = words.match(item.title, '')
    const inAll = inTitle ?? words.match(item.title, `${path} ${item.description} ${item.keywords}`)
    if (!inAll) return

    let tier = 3
    if (titleFold === trimmed) tier = 0
    else if (titleFold.startsWith(trimmed)) tier = 1
    else if (inTitle && inTitle.rank <= 1) tier = 2
    else if (inAll.rank <= 1) tier = 3
    else tier = 4 // typo match

    scored.push({
      item,
      tier: tier * 2 + (item.isShortcut ? 1 : 0),
      rank: inAll.rank,
      order,
    })
  })

  scored.sort((a, b) => a.tier - b.tier || a.rank - b.rank || a.order - b.order)
  return scored.map(({ item }) => item)
}

/** Groups ranked results by area / sub-page, numbering items in visual display order. */
export function groupSettingsResults(results: readonly SettingItem[]) {
  const grouped: {
    key: string
    area: AreaName
    subpage?: AISubpage
    items: { item: SettingItem; index: number }[]
  }[] = []
  const byKey = new Map<string, (typeof grouped)[number]>()
  for (const item of results) {
    const key = item.subpage ? `${item.area} › ${item.subpage}` : item.area
    let group = byKey.get(key)
    if (!group) {
      group = { key, area: item.area, subpage: item.subpage, items: [] }
      byKey.set(key, group)
      grouped.push(group)
    }
    group.items.push({ item, index: 0 })
  }
  let visualIndex = 0
  for (const group of grouped) {
    for (const entry of group.items) {
      entry.index = visualIndex++
    }
  }
  return grouped
}
