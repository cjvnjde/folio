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
import { ChevronRight, Search, X } from 'lucide-react'
import type { Dictionary, GitStatus } from '../api'
import { MemorySettings } from '../memory/MemorySettings'
import { Modal } from '../ui/Modal'
import { About } from './About'
import { AISettings } from './AISettings'
import { AppearanceSettings } from './AppearanceSettings'
import { DeviceSettings, type DeviceSync } from './DeviceSettings'
import { EditorSettings } from './EditorSettings'
import { GitSettings } from './GitSettings'
import { Loaded } from './Loaded'
import { MCPServerSettings } from './MCPServerSettings'
import { ModelSettings } from './ModelSettings'
import { themes } from './choices'
import { aiNeedsAttention } from './connections'
import { notifications } from './notifications'
import { ProviderSettings } from './ProviderSettings'
import { SearchSettings } from './SearchSettings'
import { areaIcons, SettingsResults } from './SettingsResults'
import { ShortcutSettings } from './ShortcutSettings'
import { providersKey } from './useCatalog'
import { gitStuck, type useGitStatus } from './useGitStatus'
import { usePersonal } from './usePersonal'
import { demo } from '../lib/demo'
import { shortModelName } from '../lib/modelName'
import { release } from '../lib/release'
import { forInputMethod } from '../ui/inputMethod'
import { useTouch } from '../ui/typing'
import { smallScreen, useMediaQuery } from '../ui/useMediaQuery'
import { dayInText } from '../vault/dates'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import type { Session } from '../session/session'
import {
  buildSettingsIndex,
  groupSettingsResults,
  searchSettings,
  type AISubpage,
  type AreaName,
  type SettingItem,
} from './settingsSearch'
import { useSettingHit, type SettingHit } from './useSettingHit'
import type { Own } from './values'
import './areas.css'

interface Area {
  name: AreaName
  /** How it is set, for the list on a phone. */
  state?: string
  page: ReactNode
}

function gitState({ mode, lastCheckpoint, lastSuccess }: GitStatus, stuck: boolean) {
  if (stuck) return 'Needs your attention'
  const at = mode === 'local' ? lastCheckpoint : lastSuccess
  const word = mode === 'local' ? 'Recorded' : 'Synced'
  if (!at) return `Not ${word.toLowerCase()} yet`
  return `${word} ${dayInText(at)}`
}

const noDictionaries: readonly Dictionary[] = []

const areaNames: readonly AreaName[] = ['Appearance', 'Editor', 'Shortcuts', 'AI', 'Git', 'Device', 'About']
const aiSubpages: readonly AISubpage[] = ['Models', 'Providers', 'MCP servers', 'Search', 'Memory']

function resolveSection(section?: string): { area?: AreaName; subpage?: AISubpage; query?: string } {
  const parts = (section ?? '')
    .split(/[→›>/]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts[0]?.toLowerCase() === 'settings') parts.shift()
  if (!parts.length) return {}
  const match = (value: string): { area?: AreaName; subpage?: AISubpage } | undefined => {
    const lower = value.toLowerCase()
    const area = areaNames.find((name) => name.toLowerCase() === lower)
    if (area) return { area }
    if (lower === 'mcp' || lower === 'mcp server' || lower === 'servers')
      return { area: 'AI', subpage: 'MCP servers' }
    const subpage = aiSubpages.find((name) => name.toLowerCase() === lower)
    if (subpage) return { area: 'AI', subpage }
  }
  const direct = match(parts.at(-1)!)
  if (direct) return direct
  return { query: parts.join(' ') }
}

export function Settings({
  session,
  values,
  dictionaries,
  onModels,
  git,
  deployed,
  sync,
  onSignOut,
  start,
  section,
  update,
  close,
}: Own & {
  session: Session
  dictionaries: OwnDictionaries
  onModels: (config: Session['ai']) => void
  git: ReturnType<typeof useGitStatus>
  deployed?: string
  sync: DeviceSync
  onSignOut: () => Promise<void> | void
  /** The area to open first. */
  start?: AreaName
  /** An area, AI sub-page or setting name to jump to when opened. */
  section?: string
  close: () => void
}) {
  const { configured, model } = session.ai
  // style.css has the same width.
  const small = useMediaQuery(smallScreen)
  const touch = useTouch()
  const phone = touch && small
  const ownDictionaries = useSyncExternalStore(dictionaries.watch, () => dictionaries.list) ?? noDictionaries
  const state = usePersonal(!demo && configured)
  const initial = useMemo(() => resolveSection(section), [section])
  const [chosen, choose] = useState(start ?? initial.area)
  const [left, setLeft] = useState<AreaName | AISubpage>()
  // Sub-pages of AI: Models, Providers, MCP servers, Search, and Memory.
  const [subpage, setSubpage] = useState<AISubpage | undefined>(initial.subpage)
  const [query, setQuery] = useState('')
  const [activeResult, setActiveResult] = useState(0)
  const resultsId = useId()
  const [hit, setHit] = useState<SettingHit>()
  const appliedSection = useRef<string | undefined>(undefined)
  const aiAttention = values.ai.enabled && aiNeedsAttention(session.ai)
  const deviceAttention = !demo && (sync.expired || !!sync.error || (!sync.online && sync.pending > 0))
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
        syncStatus: sync.status,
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
      sync.status,
      touch,
      phone,
      state.personal,
      canNotify,
    ],
  )
  const results = useMemo(() => (searching ? searchSettings(index, query) : []), [searching, index, query])
  useEffect(() => {
    if (!section || appliedSection.current === section) return
    appliedSection.current = section
    if (initial.area) {
      choose(initial.area)
      setSubpage(initial.subpage)
      setHit(undefined)
      setQuery('')
      return
    }
    if (!initial.query) return
    const [top] = searchSettings(index, initial.query)
    if (top) {
      choose(top.area)
      setSubpage(top.area === 'AI' ? top.subpage : undefined)
      setHit({ id: top.id, fallbackId: top.fallbackId, focusControl: false })
    } else setQuery(initial.query)
  }, [section, initial, index])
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
      state: [
        themes.find(({ value }) => value === (values.theme ?? session.theme))?.label,
        values.contentWidth,
      ].join(', '),
      page: <AppearanceSettings {...{ session, values, update }} />,
    },
    {
      name: 'Editor',
      state: `Spelling ${values.spelling ? 'on' : 'off'}`,
      page: <EditorSettings {...{ values, dictionaries, update }} />,
    },
  ]
  // A phone has no keys to press.
  if (!phone) {
    const changed = Object.keys(values.shortcuts).length
    areas.push({
      name: 'Shortcuts',
      state: changed ? `${changed} changed` : 'Default',
      page: <ShortcutSettings shortcuts={values.shortcuts} change={(shortcuts) => update({ shortcuts })} />,
    })
  }
  if (!demo) {
    areas.push({
      name: 'AI',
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
      state: gitState(git.status, git.stuck),
      page: <GitSettings {...git} status={git.status} />,
    })
  if (!demo)
    areas.push({
      name: 'Device',
      state: sync.status,
      page: <DeviceSettings session={session} sync={sync} onSignOut={onSignOut} />,
    })
  areas.push({
    name: 'About',
    state: deployed ? 'Update ready' : release,
    page: <About deployed={deployed} pending={sync.pending} />,
  })

  // The owner probably came for what needs them.
  const first = git.stuck ? 'Git' : deviceAttention ? 'Device' : deployed ? 'About' : 'Appearance'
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
  const pageKey = inSubpage ?? area?.name
  useSettingHit(pageRef, pageKey, hit, () => setHit(undefined))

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
        areas.map(({ name, state }) => {
          const Icon = areaIcons[name]
          return (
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
              {name === 'Device' && deviceAttention && (
                <span className="attention" role="img" aria-label={sync.status} title={sync.status} />
              )}
              {small && <ChevronRight size={15} />}
              {!small && name === 'About' && deployed && <small>Update</small>}
            </button>
          )
        })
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
