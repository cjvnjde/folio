import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Shrink } from 'lucide-react'
import type { ChatMessage, Conversation, ModelCost } from '../api'
import { modelInUse, modelSettings, unavailable } from './models'
import { chatEnd, chatPending, conversation, type Summary } from './pageState'
import { summarize } from './summarize'
import type { Surface } from './types'
import { shownChat } from './versions'

/** Below this fill percentage, the inline ring stays hidden so short chats have zero extra chrome. */
export const quietContextThreshold = 15

/** Above this fill percentage, the ring and bar shift to soft amber. */
export const warmContextThreshold = 80

/** Matches room(window) in internal/ai/earlier.go. */
const largeWindow = 400_000
const mostWritten = 128_000

function contextRoom(window: number) {
  return window < largeWindow ? Math.floor(window / 4) * 3 : window - mostWritten
}

const ringStroke = 1.8

const count = (n: number) => n.toLocaleString('en-US')

function cacheRate(models?: ModelCost[]) {
  if (!models?.length) return 0
  let read = 0
  let cached = 0
  for (const line of models) {
    read += line.read
    cached += line.cached
  }
  return read > 0 && cached > 0 ? Math.round((100 * cached) / read) : 0
}

export interface ContextUsage {
  chat: Conversation
  latest: ChatMessage
  used: number
  limit: number
  modelWindow: number
  pct: number
  clampedPct: number
  showRing: boolean
  warm: boolean
  cached: number
  tokenRatio: string
  summaryText: string
  alreadyCompacted: boolean
}

/** Computes context window usage for the active chat and currently selected model. */
export function useContextUsage({ page, options }: Pick<Surface, 'page' | 'options'>): ContextUsage | null {
  const chat = conversation(page)
  const { question, after } = chatEnd(page)
  const version = useMemo(() => chat && shownChat(chat, { question, after }), [chat, question, after])
  const latest = useMemo(() => version?.messages.findLast((message) => message.author === 'ai'), [version])

  const used = latest?.contextUsed ?? 0
  const selectedModel = modelInUse(options, page.drafts.prompt).model
  const modelWindow = (selectedModel && options.session.ai.windows?.[selectedModel]) || 0
  const limit = modelWindow > 0 ? contextRoom(modelWindow) : (latest?.contextLimit ?? 0)
  if (!options.session.ai.configured || !chat || !latest || used <= 0 || limit <= 0) return null

  const pct = Math.round((100 * used) / limit)
  const clampedPct = Math.min(100, pct)
  const warm = pct >= warmContextThreshold
  const cached = cacheRate(latest.cost)
  const tokenRatio = `${count(used)} / ${count(limit)} tokens`
  const summaryText = [
    `${tokenRatio} (${pct}%)`,
    modelWindow > 0 && `${count(modelWindow)} window`,
    cached > 0 && `${cached}% cached`,
  ]
    .filter(Boolean)
    .join(' · ')
  const alreadyCompacted = !!latest.summary

  return {
    chat,
    latest,
    used,
    limit,
    modelWindow,
    pct,
    clampedPct,
    showRing: pct >= quietContextThreshold,
    warm,
    cached,
    tokenRatio,
    summaryText,
    alreadyCompacted,
  }
}

/** Compact circular progress ring indicating how full the context window is. */
export function ContextRing({
  clampedPct,
  warm,
  size = 13,
}: {
  clampedPct: number
  warm: boolean
  size?: number
}) {
  const radius = (size - ringStroke) / 2
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference * (1 - clampedPct / 100)
  return (
    <svg
      className={warm ? 'ai-context-ring is-warm' : 'ai-context-ring'}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
    >
      <circle className="ai-context-track" cx={size / 2} cy={size / 2} r={radius} strokeWidth={ringStroke} />
      <circle
        className="ai-context-fill"
        cx={size / 2}
        cy={size / 2}
        r={radius}
        strokeWidth={ringStroke}
        strokeDasharray={circumference}
        strokeDashoffset={dashOffset}
      />
    </svg>
  )
}

interface DetailsProps extends Surface {
  usage: ContextUsage
  close: () => void
}

export const summaryNames: Record<Summary, string> = {
  compact: 'Compacting…',
  handoff: 'Starting fresh chat…',
}

/**
 * Context window breakdown, optional focus note, manual compaction, and fresh-chat handoff.
 * Rendered inside the unified model popover once a chat has token usage.
 */
export function ContextDetails({ book, page, doc, options, usage, close }: DetailsProps) {
  const [focus, setFocus] = useState('')
  const { chat, latest, pct, clampedPct, warm, cached, tokenRatio, modelWindow, alreadyCompacted } = usage
  const busy = page.summarizing[chat.id]
  const pending = !!chatPending(page)
  const offline = !!unavailable(options)
  const canCompact = !busy && !pending && !offline && !alreadyCompacted
  const canHandoff = !busy && !pending && !offline

  // Only the popover where it was started closes at the end.
  const there = useRef(false)
  useEffect(() => {
    there.current = true
    return () => {
      there.current = false
    }
  }, [])
  async function start(summary: Summary) {
    const done = await summarize(book, doc.id, chat.id, summary, {
      focus: focus.trim() || undefined,
      after: latest.id,
      ...modelSettings(options, page.drafts.prompt),
    })
    if (done && there.current) close()
  }

  return (
    <div className="ai-context-section">
      <div className="ai-context-head">
        <span>Context window</span>
        <strong className={warm ? 'is-warm' : undefined}>{pct}%</strong>
      </div>
      <div className="ai-context-bar" aria-hidden="true">
        <div
          className={warm ? 'ai-context-bar-fill is-warm' : 'ai-context-bar-fill'}
          style={{ width: `${clampedPct}%` }}
        />
      </div>
      <div className="ai-context-meta">
        <span>{tokenRatio}</span>
        {cached > 0 && (
          <span>
            <span className="ai-context-cache-dot" aria-hidden="true" />
            {cached}% cached
          </span>
        )}
      </div>
      {modelWindow > 0 && <div className="ai-context-window">Model window: {count(modelWindow)} tokens</div>}
      <input
        type="text"
        className="field ai-context-focus"
        data-choice={!busy || undefined}
        aria-label="What to keep when summarizing"
        placeholder="Optional: what to keep (tables, citations…)"
        value={focus}
        disabled={!!busy}
        maxLength={1000}
        onChange={(event) => setFocus(event.target.value)}
      />
      <div className="ai-context-actions">
        <button
          type="button"
          className="ai-context-action"
          data-choice={canCompact || undefined}
          disabled={!canCompact}
          onClick={() => void start('compact')}
        >
          <Shrink size={15} />
          <span>
            <span>{busy === 'compact' ? summaryNames.compact : 'Compact now'}</span>
            <small>
              {alreadyCompacted
                ? 'Already compacted'
                : 'Summarize earlier turns in place while cache is warm'}
            </small>
          </span>
        </button>
        <button
          type="button"
          className="ai-context-action"
          data-choice={canHandoff || undefined}
          disabled={!canHandoff}
          onClick={() => void start('handoff')}
        >
          <ArrowUpRight size={15} />
          <span>
            <span>{busy === 'handoff' ? summaryNames.handoff : 'Start fresh with summary'}</span>
            <small>New chat with a clean brief; keeps this chat intact</small>
          </span>
        </button>
      </div>
    </div>
  )
}
