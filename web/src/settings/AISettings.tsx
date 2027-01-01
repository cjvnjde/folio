import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { memoryState, webSearchState } from './choices'
import { Instructions } from './Instructions'
import { NotificationSettings } from './NotificationSettings'
import { type PersonalState } from './usePersonal'
import { errorMessage } from '../lib/errors'
import { shortModelName } from '../lib/modelName'
import type { Session } from '../session/session'
import type { AISubpage, AreaName } from './areas'
import type { Own } from './values'
import { Loaded } from './Loaded'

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
          ? `${there ? `It asks before it changes something in ${there}. ` : ''}You turn on the automations that it makes.`
          : there
            ? `It changes things in ${there} and turns on the automations that it makes, without asking you first.`
            : 'The automations that it makes are on at once.'}
      </small>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

/** Whether to save full AI provider requests and responses for debugging. */
function CallLogging({
  logCalls,
  change,
}: {
  logCalls: boolean
  change: (logCalls: boolean) => Promise<void>
}) {
  const [error, setError] = useState('')
  return (
    <div className="settings-item" data-setting-id="ai-log-calls">
      <label>
        Log AI calls
        <input
          type="checkbox"
          role="switch"
          checked={logCalls}
          onChange={(event) => {
            setError('')
            change(event.target.checked).catch((failure) => setError(errorMessage(failure)))
          }}
        />
      </label>
      <small>
        Save full requests and responses to AI providers for debugging (readable over MCP with the{' '}
        <code>logs</code> scope). API keys are omitted; keeps the last 500 calls.
      </small>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}

function searchSummary(config: Session['ai']) {
  const s = config.search
  if (!s) return { subtitle: 'Web, papers and vault semantic search', status: 'Auto' }
  const web = webSearchState(s)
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

/** Leads to a page of its own. */
function More({
  name,
  about,
  status,
  warn,
  back,
  openPage,
}: {
  name: AISubpage
  about: string
  status: string
  warn?: boolean
  back?: AreaName | AISubpage
  openPage: (page: AISubpage) => void
}) {
  return (
    <button type="button" className="settings-more" autoFocus={back === name} onClick={() => openPage(name)}>
      <span>
        {name}
        <small>{about}</small>
      </span>
      <span className={`settings-more-status${warn ? ' is-warn' : ''}`}>
        {warn && <span className="attention" aria-hidden="true" />}
        {status}
      </span>
      <ChevronRight size={15} />
    </button>
  )
}

export function AISettings({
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
  back?: AreaName | AISubpage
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
  const more = { back, openPage }
  // It runs on the server, for all devices.
  const indexes = !ai.enabled && !!config.search?.semanticModel
  return (
    <>
      <div className="settings-item" data-setting-id="ai-enabled">
        <label>
          Enable AI features
          <input
            type="checkbox"
            role="switch"
            checked={ai.enabled}
            onChange={(e) => update({ ai: { enabled: e.target.checked } })}
          />
        </label>
        {!ai.enabled && (
          <small>
            Comments stay in your vault. Nothing is sent to AI
            {indexes ? ', except your notes for semantic search, which still runs on the server.' : '.'}
          </small>
        )}
      </div>
      {indexes && config.canManage && (
        <More name="Search" {...more} about={search.subtitle} status={search.status} />
      )}
      {ai.enabled && (
        <>
          {showSetup && (
            <div className="settings-part">
              <div className="settings-caption">Setup</div>
              {config.configured && (
                <More name="Models" {...more} about={models.subtitle} status={models.status} />
              )}
              {showConnections && (
                <>
                  <More
                    name="Providers"
                    {...more}
                    about={
                      providers.length
                        ? [...new Set(providers.map((p) => p.name))].join(', ')
                        : 'OpenRouter, AI Studio, local proxies'
                    }
                    warn={providerSummary.warn}
                    status={providerSummary.text}
                  />
                  <More
                    name="MCP servers"
                    {...more}
                    about={
                      servers.length
                        ? [...new Set(servers.map((s) => '@' + s.name))].join(', ')
                        : 'External tools mentioned with @'
                    }
                    warn={serverSummary.warn}
                    status={serverSummary.text}
                  />
                  <More name="Search" {...more} about={search.subtitle} status={search.status} />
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
                    <CallLogging
                      logCalls={personal.logCalls}
                      change={(logCalls) => state.change({ logCalls })}
                    />
                    {session.trusted && <NotificationSettings />}
                  </div>
                  <div className="settings-part">
                    <More
                      name="Memory"
                      {...more}
                      about="What the assistant remembers about you"
                      status={memoryState(personal.remember, personal.memories.length)}
                    />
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
