import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import {
  ChevronRight,
  GitBranch,
  Info,
  Keyboard,
  Palette,
  Search,
  Sparkles,
  Type,
  X,
  type LucideIcon,
} from 'lucide-react'
import { saveSearchSettings, type Dictionary, type GitStatus, type Personal } from '../api'
import { MemorySettings } from '../memory/MemorySettings'
import { Modal } from '../ui/Modal'
import { GitSettings } from './GitSettings'
import { MCPServerSettings } from './MCPServerSettings'
import { ModelSettings } from './ModelSettings'
import { aiNeedsAttention } from './connections'
import { Instructions } from './Instructions'
import { NotificationSettings } from './NotificationSettings'
import { notifications } from './notifications'
import { ProviderSettings } from './ProviderSettings'
import { SearchSettings } from './SearchSettings'
import { ShortcutSettings } from './ShortcutSettings'
import { providersKey } from './useCatalog'
import { gitStuck, type useGitStatus } from './useGitStatus'
import { usePersonal, type PersonalState } from './usePersonal'
import { skinTones, type SkinTone } from '../icons/emojiState'
import { demo } from '../lib/demo'
import { errorMessage } from '../lib/errors'
import { shortModelName } from '../lib/modelName'
import { release } from '../lib/release'
import { oneForm } from '../lib/text'
import type { Shortcuts } from '../ui/commands'
import { forInputMethod } from '../ui/inputMethod'
import { isStill } from '../ui/motion'
import { Select, SelectSeveral } from '../ui/Select'
import { useTouch } from '../ui/typing'
import { smallScreen, useMediaQuery } from '../ui/useMediaQuery'
import { useStableCallback } from '../ui/useStableCallback'
import { day } from '../vault/dates'
import { languages, languagesToCheck } from '../spelling/dictionaries'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import type { Session } from '../session/session'
import { shareState, stateShared } from '../sync/appState'
import type { AIPreferences } from '../assistant/types'
import { Dictionaries } from './Dictionaries'
import {
  buildSettingsIndex,
  groupSettingsResults,
  searchSettings,
  searchWordPattern,
  type AISubpage,
  type AreaName,
  type SettingItem,
} from './settingsSearch'
import './areas.css'

export interface SettingsValues {
  theme?: Session['theme']
  fontSize: number
  contentWidth: 'narrow' | 'medium' | 'wide'
  skinTone: SkinTone
  revealMarkup: boolean
  invisibles: boolean
  spelling: boolean
  // The languages to check, also IDs of dictionaries. Without a choice, the ones of the browser.
  spellingLanguages?: string[]
  shortcuts: Shortcuts
  ai: AIPreferences
}

const themes: { value: Session['theme']; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]
const fontSizes = [
  { value: 0, label: 'Default' },
  ...Array.from({ length: 13 }, (_, i) => ({ value: i + 12, label: `${i + 12} px` })),
]
const widths: { value: SettingsValues['contentWidth']; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'medium', label: 'Medium' },
  { value: 'wide', label: 'Wide' },
]

/** Changes what the app remembers for all devices. */
interface Own {
  values: SettingsValues
  update: (change: Partial<SettingsValues>) => void
}

/** Whether this device looks like the others. Each device has this switch for itself. */
function SharedState() {
  const [shared, setShared] = useState(stateShared)
  return (
    <div className="settings-part" data-setting-id="sharedState">
      <label>
        Sync view and settings
        <input
          type="checkbox"
          role="switch"
          checked={shared}
          onChange={({ target }) => {
            shareState(target.checked)
            setShared(stateShared())
          }}
        />
      </label>
      <small>
        {shared
          ? 'Open folders, panels, reading positions and settings are the same as on your other devices.'
          : 'This device keeps its view and settings to itself. Your notes still sync.'}
      </small>
    </div>
  )
}

function Appearance({ session, values, update }: Own & { session: Session }) {
  const themeLabel = useId()
  const fontSizeLabel = useId()
  const widthLabel = useId()
  const toneLabel = useId()
  return (
    <>
      <label data-setting-id="theme">
        <span id={themeLabel}>Theme</span>
        <Select
          aria-labelledby={themeLabel}
          value={values.theme ?? session.theme}
          options={themes}
          onChange={(theme) => update({ theme })}
        />
      </label>
      <label data-setting-id="fontSize">
        <span id={fontSizeLabel}>Editor font size</span>
        <Select
          aria-labelledby={fontSizeLabel}
          value={values.fontSize}
          options={fontSizes}
          onChange={(fontSize) => update({ fontSize })}
        />
      </label>
      <label data-setting-id="contentWidth">
        <span id={widthLabel}>Content width</span>
        <Select
          aria-labelledby={widthLabel}
          value={values.contentWidth}
          options={widths}
          onChange={(contentWidth) => update({ contentWidth })}
        />
      </label>
      <div className="settings-row" data-setting-id="skinTone">
        <span id={toneLabel}>Emoji skin tone</span>
        <RadioGroup
          className="skin-tones"
          aria-labelledby={toneLabel}
          value={values.skinTone}
          onValueChange={(skinTone) => update({ skinTone })}
        >
          {skinTones.map(({ value, label, sample }) => (
            <Radio.Root
              key={value || 'default'}
              value={value}
              nativeButton
              render={<button type="button" />}
              aria-label={label}
              title={label}
            >
              {sample}
            </Radio.Root>
          ))}
        </RadioGroup>
      </div>
      {!demo && session.trusted && <SharedState />}
    </>
  )
}

function EditorSettings({ values, dictionaries, update }: Own & { dictionaries: OwnDictionaries }) {
  const spellingLanguagesLabel = useId()
  // Phones and tablets check the spelling themselves, with their keyboard.
  const touch = useTouch()
  const own = useSyncExternalStore(dictionaries.watch, () => dictionaries.list) ?? []
  const spellingLanguages = languagesToCheck(values.spellingLanguages, own)
  // The upload takes a while, and the choice can change meanwhile.
  const check = useStableCallback((id: string) =>
    update({ spellingLanguages: [...new Set([...spellingLanguages, id])] }),
  )
  return (
    <>
      <div className="settings-part">
        <div className="settings-item" data-setting-id="revealMarkup">
          <label>
            Reveal Markdown on focus
            <input
              type="checkbox"
              role="switch"
              checked={values.revealMarkup}
              onChange={(e) => update({ revealMarkup: e.target.checked })}
            />
          </label>
          <small>Show the Markdown around the caret, such as the stars of bold text.</small>
        </div>
        <div className="settings-item" data-setting-id="invisibles">
          <label>
            Show invisible characters
            <input
              type="checkbox"
              role="switch"
              checked={values.invisibles}
              onChange={(e) => update({ invisibles: e.target.checked })}
            />
          </label>
          <small>Mark spaces, tabs, line breaks and non-breaking or zero-width spaces.</small>
        </div>
      </div>
      <div className="settings-part">
        <div className="settings-item" data-setting-id="spelling">
          <label>
            Check spelling
            <input
              type="checkbox"
              role="switch"
              checked={values.spelling}
              onChange={(e) => update({ spelling: e.target.checked })}
            />
          </label>
          <small>
            Underline words that may be wrong.
            {!touch && spellingLanguages.length > 0 && ' Right-click one to correct it.'}
          </small>
        </div>
        {values.spelling && !touch && (
          <div className="settings-item" data-setting-id="spellingLanguages">
            <label>
              <span id={spellingLanguagesLabel}>Languages to check</span>
              <SelectSeveral
                aria-labelledby={spellingLanguagesLabel}
                value={spellingLanguages}
                options={[...languages, ...own.map(({ id, name }) => ({ value: id, label: name }))]}
                placeholder="Left to the browser"
                onChange={(spellingLanguages) => update({ spellingLanguages })}
              />
            </label>
          </div>
        )}
        {values.spelling && !touch && <Dictionaries own={dictionaries} list={own} onAdded={check} />}
      </div>
    </>
  )
}

/** Shows what is stored about the owner once it is here. */
function Loaded({
  state,
  children,
}: {
  state: PersonalState
  children: (personal: NonNullable<PersonalState['personal']>) => ReactNode
}) {
  const { personal, error, load } = state
  if (personal) return children(personal)
  if (!error) return <small role="status">Loading…</small>
  return (
    <p role="alert">
      {error}{' '}
      <button className="secondary" onClick={() => void load()}>
        Try again
      </button>
    </p>
  )
}

const names = new Intl.ListFormat('en', { type: 'conjunction' })

/** Whether the assistant may go on by itself where it can't be undone. */
function WithoutAsking({
  servers,
  askFirst,
  change,
}: {
  servers: string[]
  askFirst: boolean
  change: (askFirst: boolean) => Promise<void>
}) {
  const [error, setError] = useState('')
  const there = servers.length && names.format(servers)
  return (
    <div className="settings-item" data-setting-id="ai-ask-first">
      <label>
        Work without asking
        <input
          type="checkbox"
          role="switch"
          checked={!askFirst}
          onChange={(event) => {
            setError('')
            change(!event.target.checked).catch((failure) => setError(errorMessage(failure)))
          }}
        />
      </label>
      <small>
        {askFirst
          ? `${there ? `It asks before it changes something in ${there}. ` : ''}You turn on the tasks that it schedules.`
          : there
            ? `It changes things in ${there} and turns on the tasks that it schedules, without asking you first.`
            : 'The tasks that it schedules are on at once.'}
      </small>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

function searchSummary(config: Session['ai']) {
  const s = config.search
  if (!s) return { subtitle: 'Web, papers and vault semantic search', status: 'Auto' }
  const labels: Record<string, string> = {
    off: 'Off',
    auto: 'Auto',
    brave: 'Brave',
    searxng: 'SearXNG',
    tavily: 'Tavily',
    exa: 'Exa',
    openrouter: 'OpenRouter',
  }
  const web = s.webKillSwitch ? 'Off' : s.webEnvLabel || labels[s.webBackend] || s.webBackend
  const parts: string[] = []
  parts.push(`Web: ${web}`)
  if (s.papersEnabled) parts.push('Papers')
  if (s.semanticModel) parts.push('Semantic')
  const status = s.semanticModel ? 'Hybrid' : web
  return { subtitle: parts.join(' · '), status }
}

function connectionSummary(items: readonly { status?: string }[]) {
  const issues = items.filter((item) => item.status && item.status !== 'active').length
  const active = items.length - issues
  if (issues > 0) return { text: `${issues} ${issues === 1 ? 'needs' : 'need'} attention`, warn: true }
  if (active === 0) return { text: 'None yet', warn: false }
  return { text: `${active} active`, warn: false }
}

function modelSummary(config: Session['ai']) {
  const chatCount = Object.keys(config.models).length
  const pictureCount = config.imageModels.length
  const voiceCount = config.voiceModel ? 1 : 0
  const wordsCount = config.wordsModel ? 1 : 0
  const total = chatCount + pictureCount + voiceCount + wordsCount
  const extras: string[] = []
  if (chatCount > 1) extras.push(`${chatCount} chat`)
  if (pictureCount > 0) extras.push(`${pictureCount} ${pictureCount === 1 ? 'picture' : 'pictures'}`)
  if (voiceCount > 0) extras.push('voice')
  if (wordsCount > 0) extras.push('words')
  const subtitle = config.model
    ? [shortModelName(config.model), extras.join(', ')].filter(Boolean).join(' · ')
    : total > 0
      ? extras.join(', ')
      : 'Chat, pictures, voice and suggested words'
  const status = total === 0 ? 'None yet' : `${total} enabled`
  return { subtitle, status }
}

function AISettings({
  session,
  values: { ai },
  update,
  onModels,
  state,
  openPage,
  back,
}: Own & {
  session: Session
  onModels: (config: Session['ai']) => void
  state: PersonalState
  openPage: (page: AISubpage) => void
  /** The sub-page that the owner just came back from. */
  back?: AISubpage
}) {
  const config = session.ai
  const [disablingSemantic, setDisablingSemantic] = useState(false)
  const [semanticOffError, setSemanticOffError] = useState('')
  const providers = config.providers ?? []
  const servers = config.allServers ?? config.servers ?? []
  const providerSummary = connectionSummary(providers)
  const serverSummary = connectionSummary(servers)
  const models = modelSummary(config)
  const search = searchSummary(config)
  const showConnections = config.canManage || providers.length > 0 || servers.length > 0
  const showSetup = config.configured || showConnections
  function toggleAI(enabled: boolean) {
    update({ ai: { enabled } })
    if (!enabled && config.search?.semanticModel && config.canManage) {
      setDisablingSemantic(true)
      setSemanticOffError('')
      saveSearchSettings({ semanticModel: '' })
        .then((res) => {
          if (res.config) onModels(res.config)
        })
        .catch((failure) => setSemanticOffError(errorMessage(failure)))
        .finally(() => setDisablingSemantic(false))
    } else if (enabled) {
      setSemanticOffError('')
    }
  }
  return (
    <>
      <div className="settings-item" data-setting-id="ai-enabled">
        <label>
          Enable AI features
          <input
            type="checkbox"
            role="switch"
            checked={ai.enabled}
            onChange={(e) => toggleAI(e.target.checked)}
          />
        </label>
        {!ai.enabled && (
          <small>
            {disablingSemantic
              ? 'Comments stay in your vault. Turning off semantic search indexing…'
              : config.search?.semanticModel
                ? 'Comments stay in your vault. Semantic search is still enabled on the server; reconnect and turn it off to stop background indexing.'
                : 'Comments stay in your vault. Nothing is sent to AI.'}
          </small>
        )}
        {!ai.enabled && semanticOffError && (
          <div role="alert" className="conn-notice is-danger">
            {semanticOffError}
          </div>
        )}
      </div>
      {ai.enabled && (
        <>
          {showSetup && (
            <div className="settings-part">
              <div className="settings-caption">Setup</div>
              {config.configured && (
                <button
                  type="button"
                  className="settings-more"
                  autoFocus={back === 'Models'}
                  onClick={() => openPage('Models')}
                >
                  <span>
                    Models
                    <small>{models.subtitle}</small>
                  </span>
                  <span className="settings-more-status">{models.status}</span>
                  <ChevronRight size={15} />
                </button>
              )}
              {showConnections && (
                <>
                  <button
                    type="button"
                    className="settings-more"
                    autoFocus={back === 'Providers'}
                    onClick={() => openPage('Providers')}
                  >
                    <span>
                      Providers
                      <small>
                        {providers.length
                          ? [...new Set(providers.map((p) => p.name))].join(', ')
                          : 'OpenRouter, AI Studio, local proxies'}
                      </small>
                    </span>
                    <span className={`settings-more-status${providerSummary.warn ? ' is-warn' : ''}`}>
                      {providerSummary.warn && <span className="attention" aria-hidden="true" />}
                      {providerSummary.text}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                  <button
                    type="button"
                    className="settings-more"
                    autoFocus={back === 'MCP servers'}
                    onClick={() => openPage('MCP servers')}
                  >
                    <span>
                      MCP servers
                      <small>
                        {servers.length
                          ? [...new Set(servers.map((s) => '@' + s.name))].join(', ')
                          : 'External tools mentioned with @'}
                      </small>
                    </span>
                    <span className={`settings-more-status${serverSummary.warn ? ' is-warn' : ''}`}>
                      {serverSummary.warn && <span className="attention" aria-hidden="true" />}
                      {serverSummary.text}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                  <button
                    type="button"
                    className="settings-more"
                    autoFocus={back === 'Search'}
                    onClick={() => openPage('Search')}
                  >
                    <span>
                      Search
                      <small>{search.subtitle}</small>
                    </span>
                    <span className="settings-more-status">{search.status}</span>
                    <ChevronRight size={15} />
                  </button>
                </>
              )}
            </div>
          )}
          {config.configured ? (
            <Loaded state={state}>
              {(personal) => (
                <>
                  <div className="settings-part">
                    <div className="settings-caption">Assistant</div>
                    <div className="settings-item" data-setting-id="ai-instructions">
                      <Instructions
                        text={personal.instructions}
                        save={(instructions) => state.change({ instructions })}
                      />
                    </div>
                    <WithoutAsking
                      servers={(config.servers ?? []).map(({ name }) => name)}
                      askFirst={personal.askFirst}
                      change={(askFirst) => state.change({ askFirst })}
                    />
                    {session.trusted && <NotificationSettings />}
                  </div>
                  <div className="settings-part">
                    <button
                      type="button"
                      className="settings-more"
                      autoFocus={back === 'Memory'}
                      onClick={() => openPage('Memory')}
                    >
                      <span>
                        Memory
                        <small>What the assistant remembers about you</small>
                      </span>
                      <span className="settings-more-status">{memoryState(personal)}</span>
                      <ChevronRight size={15} />
                    </button>
                  </div>
                </>
              )}
            </Loaded>
          ) : (
            <div className="settings-part">
              <small>
                {config.canManage
                  ? 'Add an AI provider above to choose models and use the assistant.'
                  : 'No AI provider is configured on the server.'}
              </small>
            </div>
          )}
        </>
      )}
    </>
  )
}

function About({ deployed, pending }: { deployed?: string; pending: number }) {
  return (
    <div className="facts" data-setting-id="about">
      <div>
        Folio <span>{release}</span>
      </div>
      {deployed && (
        <>
          <div>
            Deployed <span>{deployed}</span>
          </div>
          {pending ? (
            <small>Finish syncing your changes before reloading.</small>
          ) : (
            <button className="secondary" onClick={() => location.reload()}>
              Reload Folio
            </button>
          )}
        </>
      )}
    </div>
  )
}

interface Area {
  name: AreaName
  Icon: LucideIcon
  /** How it is set, for the list on a phone. */
  state?: string
  page: ReactNode
}

const areaIcons: Record<AreaName, LucideIcon> = {
  Appearance: Palette,
  Editor: Type,
  Shortcuts: Keyboard,
  AI: Sparkles,
  Git: GitBranch,
  About: Info,
}

function MarkedText({ text, pattern }: { text: string; pattern?: RegExp }) {
  if (!pattern) return text
  return oneForm(text)
    .split(pattern)
    .map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part))
}

function SettingsResults({
  id,
  query,
  groups,
  activeIndex,
  onPick,
}: {
  id: string
  query: string
  groups: ReturnType<typeof groupSettingsResults>
  activeIndex: number
  onPick: (item: SettingItem, focusControl: boolean) => void
}) {
  const pattern = useMemo(() => searchWordPattern(query), [query])

  if (!groups.length) {
    return (
      <div className="settings-search-empty" role="status">
        No settings matching “{query.trim()}”
      </div>
    )
  }

  return (
    <div className="settings-results" role="listbox" aria-label="Search results" id={id}>
      {groups.map((group) => {
        const Icon = areaIcons[group.area]
        return (
          <div key={group.key} className="settings-results-group" role="group" aria-label={group.key}>
            <div className="settings-results-heading" role="presentation">
              <Icon size={13} aria-hidden="true" />
              <span>{group.key}</span>
            </div>
            {group.items.map(({ item, index }) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                id={`${id}-${index}`}
                // The arrow keys of the search field go through the results.
                tabIndex={-1}
                className="settings-result"
                data-result-index={index}
                data-active={index === activeIndex || undefined}
                onClick={() => onPick(item, false)}
              >
                <span className="settings-result-main">
                  <span className="settings-result-title">
                    <MarkedText text={item.title} pattern={pattern} />
                  </span>
                  <small className="settings-result-desc">
                    <MarkedText text={item.description} pattern={pattern} />
                  </small>
                </span>
                {item.status && <span className="settings-result-status">{item.status}</span>}
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            ))}
          </div>
        )
      })}
    </div>
  )
}

function gitState({ mode, lastCheckpoint, lastSuccess }: GitStatus, stuck: boolean) {
  if (stuck) return 'Needs your attention'
  const at = mode === 'local' ? lastCheckpoint : lastSuccess
  const word = mode === 'local' ? 'Recorded' : 'Synced'
  if (!at) return `Not ${word.toLowerCase()} yet`
  const when = day(at)
  return `${word} ${['Today', 'Yesterday'].includes(when) ? when.toLowerCase() : when}`
}

function memoryState({ remember, memories: { length: count } }: Personal) {
  if (!remember) return 'Off'
  return count ? `${count} ${count === 1 ? 'thing' : 'things'}` : 'Nothing yet'
}

const noDictionaries: readonly Dictionary[] = []

export function Settings({
  session,
  values,
  dictionaries,
  onModels,
  git,
  deployed,
  pending,
  start,
  update,
  close,
}: Own & {
  session: Session
  dictionaries: OwnDictionaries
  onModels: (config: Session['ai']) => void
  git: ReturnType<typeof useGitStatus>
  deployed?: string
  pending: number
  /** The area to open first. */
  start?: AreaName
  close: () => void
}) {
  const { configured, model } = session.ai
  // style.css has the same width.
  const small = useMediaQuery(smallScreen)
  const touch = useTouch()
  const phone = touch && small
  const ownDictionaries = useSyncExternalStore(dictionaries.watch, () => dictionaries.list) ?? noDictionaries
  const state = usePersonal(!demo && configured)
  const [chosen, choose] = useState(start)
  const [left, setLeft] = useState<AreaName | AISubpage>()
  // Sub-pages of AI: Models, Providers, MCP servers, Search, and Memory.
  const [subpage, setSubpage] = useState<AISubpage>()
  const [query, setQuery] = useState('')
  const [activeResult, setActiveResult] = useState(0)
  const resultsId = useId()
  const [hit, setHit] = useState<{ id: string; fallbackId?: string; focusControl: boolean }>()
  const aiAttention = values.ai.enabled && aiNeedsAttention(session.ai)
  const [canNotify, setCanNotify] = useState(false)
  useEffect(() => {
    void notifications().then(
      (state) => setCanNotify(state !== 'impossible'),
      () => {},
    )
  }, [])

  const searching = query.trim().length > 0
  const index = useMemo(
    () =>
      buildSettingsIndex({
        session,
        values,
        dictionaries: ownDictionaries,
        git: git.status,
        gitStuck: git.stuck,
        deployed,
        touch,
        phone,
        remember: state.personal?.remember,
        memoryCount: state.personal?.memories.length,
        canNotify,
      }),
    [
      session,
      values,
      ownDictionaries,
      git.status,
      git.stuck,
      deployed,
      touch,
      phone,
      state.personal,
      canNotify,
    ],
  )
  const results = useMemo(() => (searching ? searchSettings(index, query) : []), [searching, index, query])
  const resultGroups = useMemo(() => groupSettingsResults(results), [results])
  const orderedResults = useMemo(
    () => resultGroups.flatMap((group) => group.items.map(({ item }) => item)),
    [resultGroups],
  )
  const matchedAreas = useMemo(() => new Set(orderedResults.map((item) => item.area)), [orderedResults])
  const activeIndex = orderedResults.length ? Math.min(activeResult, orderedResults.length - 1) : 0

  const areas: Area[] = [
    {
      name: 'Appearance',
      Icon: Palette,
      state: [
        themes.find(({ value }) => value === (values.theme ?? session.theme))?.label,
        values.contentWidth,
      ].join(', '),
      page: <Appearance {...{ session, values, update }} />,
    },
    {
      name: 'Editor',
      Icon: Type,
      state: `Spelling ${values.spelling ? 'on' : 'off'}`,
      page: <EditorSettings {...{ values, dictionaries, update }} />,
    },
  ]
  // A phone has no keys to press.
  if (!phone) {
    const changed = Object.keys(values.shortcuts).length
    areas.push({
      name: 'Shortcuts',
      Icon: Keyboard,
      state: changed ? `${changed} changed` : 'Default',
      page: <ShortcutSettings shortcuts={values.shortcuts} change={(shortcuts) => update({ shortcuts })} />,
    })
  }
  if (!demo) {
    areas.push({
      name: 'AI',
      Icon: Sparkles,
      state: !configured ? 'Not set up' : values.ai.enabled ? shortModelName(model) : 'Off',
      page:
        subpage === 'Models' ? (
          <ModelSettings key={providersKey(session.ai)} session={session} onSave={onModels} />
        ) : subpage === 'Providers' ? (
          <ProviderSettings config={session.ai} onSave={onModels} />
        ) : subpage === 'MCP servers' ? (
          <MCPServerSettings config={session.ai} onSave={onModels} />
        ) : subpage === 'Search' ? (
          <SearchSettings key={providersKey(session.ai)} session={session} onSave={onModels} />
        ) : subpage === 'Memory' ? (
          <Loaded state={state}>{(personal) => <MemorySettings {...state} personal={personal} />}</Loaded>
        ) : (
          <AISettings
            {...{ session, values, update, onModels, state }}
            openPage={(next) => {
              setHit(undefined)
              setSubpage(next)
            }}
            back={
              left === 'Models' ||
              left === 'Providers' ||
              left === 'MCP servers' ||
              left === 'Search' ||
              left === 'Memory'
                ? left
                : undefined
            }
          />
        ),
    })
  }
  if (git.status)
    areas.push({
      name: 'Git',
      Icon: GitBranch,
      state: gitState(git.status, git.stuck),
      page: <GitSettings {...git} status={git.status} />,
    })
  areas.push({
    name: 'About',
    Icon: Info,
    state: deployed ? 'Update ready' : release,
    page: <About deployed={deployed} pending={pending} />,
  })

  // The owner probably came for what needs them.
  const first = git.stuck ? 'Git' : deployed ? 'About' : 'Appearance'
  const wanted = chosen ?? (small ? undefined : first)
  const area = wanted && (areas.find(({ name }) => name === wanted) ?? areas[0])
  const inSubpage = subpage && area?.name === 'AI' ? subpage : undefined
  function leave() {
    setHit(undefined)
    setLeft(inSubpage ?? area?.name)
    if (inSubpage) setSubpage(undefined)
    else choose(undefined)
  }

  const pageRef = useRef<HTMLDivElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const appliedHit = useRef<typeof hit>(undefined)
  const hitTimers = useRef<{ focus?: number; cleanup?: number; el?: HTMLElement }>({})
  const pageKey = inSubpage ?? area?.name

  useEffect(() => {
    const timers = hitTimers.current
    return () => {
      window.clearTimeout(timers.focus)
      window.clearTimeout(timers.cleanup)
    }
  }, [])

  useLayoutEffect(() => {
    const body = (searching ? resultsRef.current : pageRef.current)?.closest('.dialog-body')
    if (body) body.scrollTop = 0
  }, [pageKey, searching])

  // Keep the keyboard-selected result visible when navigating with arrow keys.
  useEffect(() => {
    if (!searching || !orderedResults.length) return
    const host = resultsRef.current ?? navRef.current
    host?.querySelector<HTMLElement>(`[data-result-index="${activeIndex}"]`)?.scrollIntoView?.({
      block: 'nearest',
    })
  }, [searching, activeIndex, orderedResults.length])

  // Scroll to and highlight a setting jumped to from search once, waiting briefly for async sections.
  useEffect(() => {
    if (!hit || appliedHit.current === hit) return
    const root = pageRef.current
    if (!root) return
    let settled = false
    let giveUpTimer: number | undefined
    let observer: MutationObserver | undefined

    const byId = (targetId: string) =>
      [...root.querySelectorAll<HTMLElement>('[data-setting-id]')].find(
        (el) => el.dataset.settingId === targetId,
      )

    const apply = (el: HTMLElement) => {
      settled = true
      appliedHit.current = hit
      observer?.disconnect()
      window.clearTimeout(giveUpTimer)
      window.clearTimeout(hitTimers.current.focus)
      window.clearTimeout(hitTimers.current.cleanup)
      hitTimers.current.el?.classList.remove('is-setting-hit')
      el.scrollIntoView?.({ behavior: isStill() ? 'instant' : 'smooth', block: 'center' })
      el.classList.remove('is-setting-hit')
      el.getBoundingClientRect()
      el.classList.add('is-setting-hit')
      hitTimers.current.el = el
      if (hit.focusControl) {
        const control = el.matches('button, input, textarea, select, [role="combobox"], [tabindex]')
          ? el
          : [...el.querySelectorAll<HTMLElement>('input, textarea, select, [role="combobox"], button')].find(
              (it) => it.tabIndex >= 0 && !it.matches(':disabled, [aria-disabled="true"]'),
            )
        // Defer focus past the Enter keyup so a newly focused button or select trigger doesn't activate.
        hitTimers.current.focus = window.setTimeout(() => control?.focus({ preventScroll: true }), 0)
      }
      hitTimers.current.cleanup = window.setTimeout(() => {
        el.classList.remove('is-setting-hit')
        if (hitTimers.current.el === el) hitTimers.current.el = undefined
      }, 1500)
      setHit(undefined)
    }

    const find = () => byId(hit.id) ?? (hit.fallbackId ? byId(hit.fallbackId) : undefined)
    const immediate = find()
    if (immediate) {
      apply(immediate)
    } else {
      observer = new MutationObserver(() => {
        if (settled) return
        const found = find()
        if (found) apply(found)
      })
      observer.observe(root, { childList: true, subtree: true })
      giveUpTimer = window.setTimeout(() => {
        observer?.disconnect()
        appliedHit.current = hit
        setHit(undefined)
      }, 2000)
    }
    return () => {
      observer?.disconnect()
      window.clearTimeout(giveUpTimer)
    }
  }, [hit, pageKey])

  // Keyboard shortcuts inside the Settings dialog: / or Mod+F focuses search; Esc clears search first.
  useEffect(() => {
    const dialog = navRef.current?.closest('dialog') ?? pageRef.current?.closest('dialog')
    if (!dialog) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (forInputMethod(event)) return
      const target = event.target as HTMLElement | null
      if (searching && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setQuery('')
        setActiveResult(0)
        searchRef.current?.focus()
        return
      }
      if (!searchRef.current) return
      if (target?.closest('[data-waits]')) return
      const inField =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        !!target?.isContentEditable
      const slash = event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !inField
      const findKey =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'f' &&
        !target?.closest('.shortcut-settings input')
      if (!slash && !findKey) return
      event.preventDefault()
      searchRef.current.focus()
      searchRef.current.select()
    }
    dialog.addEventListener('keydown', onKeyDown)
    return () => dialog.removeEventListener('keydown', onKeyDown)
  }, [searching, small, area])

  function jump(item: SettingItem, focusControl: boolean) {
    setQuery('')
    setActiveResult(0)
    setLeft(undefined)
    choose(item.area)
    setSubpage(item.area === 'AI' ? item.subpage : undefined)
    setHit({ id: item.id, fallbackId: item.fallbackId, focusControl })
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (forInputMethod(event)) return
    if (event.key === 'ArrowDown' && orderedResults.length) {
      event.preventDefault()
      setActiveResult((current) => (current + 1) % orderedResults.length)
    } else if (event.key === 'ArrowUp' && orderedResults.length) {
      event.preventDefault()
      setActiveResult((current) => (current - 1 + orderedResults.length) % orderedResults.length)
    } else if (event.key === 'Enter' && orderedResults.length) {
      event.preventDefault()
      jump(orderedResults[activeIndex] ?? orderedResults[0], true)
    } else if (event.key === 'Escape' && query) {
      event.preventDefault()
      event.stopPropagation()
      setQuery('')
      setActiveResult(0)
    }
  }

  const searchField = (
    <label className="field settings-search">
      <Search size={14} aria-hidden="true" />
      <input
        ref={searchRef}
        type="text"
        role="combobox"
        aria-label="Search settings"
        aria-expanded={orderedResults.length > 0}
        aria-controls={resultsId}
        aria-activedescendant={orderedResults.length ? `${resultsId}-${activeIndex}` : undefined}
        placeholder={small ? 'Search settings…' : 'Search…'}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          setHit(undefined)
          setQuery(event.target.value)
          setActiveResult(0)
        }}
        onKeyDown={onSearchKeyDown}
      />
      {query && (
        <button
          type="button"
          className="settings-search-clear"
          aria-label="Clear search"
          title="Clear"
          onClick={() => {
            setQuery('')
            setActiveResult(0)
            searchRef.current?.focus()
          }}
        >
          <X size={13} />
        </button>
      )}
    </label>
  )

  const list = (
    <nav
      ref={navRef}
      className={'settings-areas ' + (small ? 'page' : 'side') + (!small && searching ? ' is-searching' : '')}
      aria-label="Settings"
    >
      {!small && <h2>Settings</h2>}
      {searchField}
      {small && searching ? (
        <div className="settings settings-mobile-results">
          <SettingsResults
            id={resultsId}
            query={query}
            groups={resultGroups}
            activeIndex={activeIndex}
            onPick={jump}
          />
        </div>
      ) : (
        areas.map(({ name, Icon, state }) => (
          <button
            key={name}
            aria-current={!searching && name === area?.name ? 'page' : undefined}
            data-focus={!small && !searching && name === area?.name ? '' : undefined}
            // Back from its page.
            autoFocus={small && name === left}
            onClick={() => {
              setHit(undefined)
              setQuery('')
              setActiveResult(0)
              setLeft(undefined)
              setSubpage(undefined)
              choose(name)
            }}
          >
            <Icon size={16} />
            <span>{name}</span>
            {small && <small>{state}</small>}
            {!small && searching && matchedAreas.has(name) && (
              <span className="settings-match-dot" aria-hidden="true" />
            )}
            {name === 'Git' && git.stuck && (
              <span className="attention" role="img" aria-label={gitStuck} title={gitStuck} />
            )}
            {name === 'AI' && aiAttention && (
              <span
                className="attention"
                role="img"
                aria-label="AI connection needs attention"
                title="AI connection needs attention"
              />
            )}
            {small && <ChevronRight size={15} />}
            {!small && name === 'About' && deployed && <small>Update</small>}
          </button>
        ))
      )}
    </nav>
  )
  return (
    <Modal
      size="areas"
      label="Settings"
      title={!small && searching ? 'Search' : (inSubpage ?? area?.name ?? 'Settings')}
      close={close}
      side={!small && list}
      back={!searching && (inSubpage || (small && area)) ? leave : undefined}
    >
      {!small && searching && (
        <div ref={resultsRef} className="settings settings-page">
          <SettingsResults
            id={resultsId}
            query={query}
            groups={resultGroups}
            activeIndex={activeIndex}
            onPick={jump}
          />
        </div>
      )}
      {area ? (
        <div key={pageKey} ref={pageRef} className="settings settings-page" hidden={!small && searching}>
          {area.page}
        </div>
      ) : (
        list
      )}
    </Modal>
  )
}
