import { useId, useState, useSyncExternalStore, type ReactNode } from 'react'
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
import { Instructions } from './Instructions'
import { NotificationSettings } from './NotificationSettings'
import { ProviderSettings } from './ProviderSettings'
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
  const toneLabel = useId()
  return (
    <>
      <label>
        Theme
        <Select
          value={values.theme ?? session.theme}
          options={themes}
          onChange={(theme) => update({ theme })}
        />
      </label>
      <label>
        Editor font size
        <Select value={values.fontSize} options={fontSizes} onChange={(fontSize) => update({ fontSize })} />
      </label>
      <label>
        Content width
        <Select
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
      <label>
        Check spelling
        <input
          type="checkbox"
          role="switch"
          checked={values.spelling}
          onChange={(e) => update({ spelling: e.target.checked })}
        />
      </label>
      {values.spelling && !touch && (
        <label>
          Languages to check
          <SelectSeveral
            value={spellingLanguages}
            options={[...languages, ...own.map(({ id, name }) => ({ value: id, label: name }))]}
            placeholder="Left to the browser"
            onChange={(spellingLanguages) => update({ spellingLanguages })}
          />
        </label>
      )}
      <small>
        Underline words that may be wrong.
        {!touch && spellingLanguages.length > 0 && ' Right-click one to correct it.'}
      </small>
      {values.spelling && !touch && <Dictionaries own={dictionaries} list={own} onAdded={check} />}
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
    <div className="settings-part">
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

type AISubpage = 'Providers' | 'MCP servers' | 'Memory'

function connectionSummary(items: readonly { status?: string }[]) {
  const issues = items.filter((item) => item.status && item.status !== 'active').length
  const active = items.length - issues
  if (issues > 0) return { text: `${issues} needs attention`, warn: true }
  if (active === 0) return { text: 'None yet', warn: false }
  return { text: `${active} active`, warn: false }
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
  const providers = config.providers ?? []
  const servers = config.allServers ?? config.servers ?? []
  const providerSummary = connectionSummary(providers)
  const serverSummary = connectionSummary(servers)
  const showConnections = config.canManage || providers.length > 0 || servers.length > 0
  return (
    <>
      <label>
        Enable AI features
        <input
          type="checkbox"
          role="switch"
          checked={ai.enabled}
          onChange={(e) => update({ ai: { enabled: e.target.checked } })}
        />
      </label>
      {!ai.enabled ? (
        <small>Comments stay in your vault. Nothing is sent to AI.</small>
      ) : (
        <>
          {showConnections && (
            <div className="settings-more-group">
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
            </div>
          )}
          {config.configured ? (
            <>
              <ModelSettings key={providersKey(config)} session={session} onSave={onModels} />
              <Loaded state={state}>
                {(personal) => (
                  <>
                    <Instructions
                      text={personal.instructions}
                      save={(instructions) => state.change({ instructions })}
                    />
                    <WithoutAsking
                      servers={(config.servers ?? []).map(({ name }) => name)}
                      askFirst={personal.askFirst}
                      change={(askFirst) => state.change({ askFirst })}
                    />
                    {session.trusted && <NotificationSettings />}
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
                      <small>{memoryState(personal)}</small>
                      <ChevronRight size={15} />
                    </button>
                  </>
                )}
              </Loaded>
            </>
          ) : (
            <small>
              {config.canManage
                ? 'Add an AI provider above to choose models and use the assistant.'
                : 'No AI provider is configured on the server.'}
            </small>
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
  // Sub-pages of AI: Providers, MCP servers, and Memory.
  const [subpage, setSubpage] = useState<AISubpage>()
  const aiAttention =
    (session.ai.providers ?? []).some((p) => p.status !== 'active') ||
    (session.ai.allServers ?? []).some((s) => s.status && s.status !== 'active')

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
        subpage === 'Providers' ? (
          <ProviderSettings config={session.ai} onSave={onModels} />
        ) : subpage === 'MCP servers' ? (
          <MCPServerSettings config={session.ai} onSave={onModels} />
        ) : subpage === 'Memory' ? (
          <Loaded state={state}>{(personal) => <MemorySettings {...state} personal={personal} />}</Loaded>
        ) : (
          <AISettings
            {...{ session, values, update, onModels, state }}
            openPage={setSubpage}
            back={left === 'Providers' || left === 'MCP servers' || left === 'Memory' ? left : undefined}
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
        <div key={inSubpage ?? area.name} className="settings settings-page">
          {area.page}
        </div>
      ) : (
        list
      )}
    </Modal>
  )
}
