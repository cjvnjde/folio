import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  ChevronRight,
  GitBranch,
  Info,
  Keyboard,
  Palette,
  Sparkles,
  Type,
  type LucideIcon,
} from 'lucide-react'
import type { GitStatus, Personal } from '../api'
import { MemorySettings } from '../memory/MemorySettings'
import { Modal } from '../ui/Modal'
import { GitSettings } from './GitSettings'
import { MCPServerSettings } from './MCPServerSettings'
import { ModelSettings } from './ModelSettings'
import { aiNeedsAttention } from './connections'
import { Instructions } from './Instructions'
import { NotificationSettings } from './NotificationSettings'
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
import type { Shortcuts } from '../ui/commands'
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
    <div className="settings-part">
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
      <label>
        <span id={themeLabel}>Theme</span>
        <Select
          aria-labelledby={themeLabel}
          value={values.theme ?? session.theme}
          options={themes}
          onChange={(theme) => update({ theme })}
        />
      </label>
      <label>
        <span id={fontSizeLabel}>Editor font size</span>
        <Select
          aria-labelledby={fontSizeLabel}
          value={values.fontSize}
          options={fontSizes}
          onChange={(fontSize) => update({ fontSize })}
        />
      </label>
      <label>
        <span id={widthLabel}>Content width</span>
        <Select
          aria-labelledby={widthLabel}
          value={values.contentWidth}
          options={widths}
          onChange={(contentWidth) => update({ contentWidth })}
        />
      </label>
      <div className="settings-row">
        <span id={toneLabel}>Emoji skin tone</span>
        <div className="skin-tones" role="radiogroup" aria-labelledby={toneLabel}>
          {skinTones.map(({ value, label, sample }) => (
            <button
              key={value || 'default'}
              type="button"
              role="radio"
              aria-checked={values.skinTone === value}
              aria-label={label}
              title={label}
              onClick={() => update({ skinTone: value })}
            >
              {sample}
            </button>
          ))}
        </div>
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
        <div className="settings-item">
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
        <div className="settings-item">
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
        <div className="settings-item">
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
          <div className="settings-item">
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
    <div className="settings-item">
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

type AISubpage = 'Models' | 'Providers' | 'MCP servers' | 'Search' | 'Memory'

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
  if (issues > 0) return { text: `${issues} needs attention`, warn: true }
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
  state,
  openPage,
  back,
}: Own & {
  session: Session
  state: PersonalState
  openPage: (page: AISubpage) => void
  /** The sub-page that the owner just came back from. */
  back?: AISubpage
}) {
  const config = session.ai
  const providers = config.providers ?? []
  const servers = config.allServers ?? config.servers ?? []
  const providerSummary = connectionSummary(providers)
  const serverSummary = connectionSummary(servers)
  const models = modelSummary(config)
  const search = searchSummary(config)
  const showConnections = config.canManage || providers.length > 0 || servers.length > 0
  const showSetup = config.configured || showConnections
  return (
    <>
      <div className="settings-item">
        <label>
          Enable AI features
          <input
            type="checkbox"
            role="switch"
            checked={ai.enabled}
            onChange={(e) => update({ ai: { enabled: e.target.checked } })}
          />
        </label>
        {!ai.enabled && <small>Comments stay in your vault. Nothing is sent to AI.</small>}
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
                    <div className="settings-item">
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
    <div className="facts">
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

type AreaName = 'Appearance' | 'Editor' | 'Shortcuts' | 'AI' | 'Git' | 'About'
interface Area {
  name: AreaName
  Icon: LucideIcon
  /** How it is set, for the list on a phone. */
  state?: string
  page: ReactNode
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
  const phone = useTouch() && small
  const state = usePersonal(!demo && configured)
  const [chosen, choose] = useState(start)
  const [left, setLeft] = useState<AreaName | AISubpage>()
  // Sub-pages of AI: Models, Providers, MCP servers, and Memory.
  const [subpage, setSubpage] = useState<AISubpage>()
  const aiAttention = values.ai.enabled && aiNeedsAttention(session.ai)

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
          <SearchSettings session={session} onSave={onModels} />
        ) : subpage === 'Memory' ? (
          <Loaded state={state}>{(personal) => <MemorySettings {...state} personal={personal} />}</Loaded>
        ) : (
          <AISettings
            {...{ session, values, update, state }}
            openPage={setSubpage}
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
    setLeft(inSubpage ?? area?.name)
    if (inSubpage) setSubpage(undefined)
    else choose(undefined)
  }

  const pageRef = useRef<HTMLDivElement>(null)
  const pageKey = inSubpage ?? area?.name
  useLayoutEffect(() => {
    const body = pageRef.current?.closest('.dialog-body')
    if (body) body.scrollTop = 0
  }, [pageKey])

  const list = (
    <nav className={'settings-areas ' + (small ? 'page' : 'side')} aria-label="Settings">
      {!small && <h2>Settings</h2>}
      {areas.map(({ name, Icon, state }) => (
        <button
          key={name}
          aria-current={name === area?.name ? 'page' : undefined}
          data-focus={!small && name === area?.name ? '' : undefined}
          // Back from its page.
          autoFocus={small && name === left}
          onClick={() => {
            setLeft(undefined)
            setSubpage(undefined)
            choose(name)
          }}
        >
          <Icon size={16} />
          <span>{name}</span>
          {small && <small>{state}</small>}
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
      ))}
    </nav>
  )
  return (
    <Modal
      size="areas"
      label="Settings"
      title={inSubpage ?? area?.name ?? 'Settings'}
      close={close}
      side={!small && list}
      back={inSubpage || (small && area) ? leave : undefined}
    >
      {area ? (
        <div key={pageKey} ref={pageRef} className="settings settings-page">
          {area.page}
        </div>
      ) : (
        list
      )}
    </Modal>
  )
}
