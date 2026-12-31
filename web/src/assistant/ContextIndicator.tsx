import { useMemo, useRef, useState } from 'react'
import { Popover } from '@base-ui/react/popover'
import { ArrowUpRight, Shrink } from 'lucide-react'
import { compactChat, handoffChat, type ModelCost } from '../api'
import { errorMessage } from '../lib/errors'
import { BackCloses } from '../ui/BackCloses'
import { notify } from '../ui/Toasts'
import { modelSettings, unavailable } from './models'
import { pageOf } from './ownChat'
import { chatEnd, chatPending, conversation } from './pageState'
import type { Surface } from './types'
import { shownChat } from './versions'

/** Below this fill percentage, the ring stays hidden so short chats have zero extra chrome. */
const quietThreshold = 15

/** Above this fill percentage, the ring and bar shift to soft amber. */
const warmThreshold = 80

const ringSize = 14
const ringStroke = 1.8
const ringRadius = (ringSize - ringStroke) / 2
const ringCircumference = 2 * Math.PI * ringRadius

function formatTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1000) return `${Math.round(n / 1000)}k`
  return String(n)
}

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

interface Props extends Surface {
  menu: { side: 'top' | 'bottom'; refocus: () => void; onOpenChange: (open: boolean) => void }
}

/**
 * Whisper-quiet context window usage ring in the chat header (beside the model menu).
 * Hidden below 15% usage; clicking opens exact token & cache telemetry plus optional
 * manual compaction and fresh-chat handoff.
 */
export function ContextIndicator({ book, page, doc, options, menu }: Props) {
  const [open, setOpen] = useState(false)
  const [focus, setFocus] = useState('')
  const [busy, setBusy] = useState<'compact' | 'handoff' | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  const chat = conversation(page)
  const { question, after } = chatEnd(page)
  const version = useMemo(() => chat && shownChat(chat, { question, after }), [chat, question, after])
  const latest = useMemo(() => version?.messages.findLast((message) => message.author === 'ai'), [version])

  const used = latest?.contextUsed ?? 0
  const limit = latest?.contextLimit ?? 0
  if (!options.session.ai.configured || !chat || !latest || used <= 0 || limit <= 0) return null

  const pct = Math.min(100, Math.round((100 * used) / limit))
  if (pct < quietThreshold && !open && !busy) return null

  const warm = pct >= warmThreshold
  const cached = cacheRate(latest.cost)
  const dashOffset = ringCircumference * (1 - pct / 100)
  const title = `${formatTokens(used)} / ${formatTokens(limit)} tokens (${pct}%)${cached ? ` · ${cached}% cached` : ''}`

  const pending = !!chatPending(page)
  const offline = !!unavailable(options)
  const alreadyCompacted = (version?.messages.length ?? 0) <= 2 && !!latest.summary
  const canCompact = !busy && !pending && !offline && !alreadyCompacted
  const canHandoff = !busy && !pending && !offline

  function toggle(next: boolean) {
    if (busy && !next) return
    setOpen(next)
    menu.onOpenChange(next)
    if (!next) menu.refocus()
  }

  async function onCompact() {
    if (!canCompact || !chat || !latest) return
    setBusy('compact')
    try {
      const result = await compactChat(chat.id, {
        focus: focus.trim() || undefined,
        after: latest.id,
        ...modelSettings(options, page.drafts.prompt),
      })
      book.compacted(doc.id, chat.id, result)
      setFocus('')
      setOpen(false)
      menu.onOpenChange(false)
      menu.refocus()
      notify('Chat compacted.')
    } catch (error) {
      options.onError(errorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  async function onHandoff() {
    if (!canHandoff || !chat || !latest) return
    setBusy('handoff')
    try {
      const result = await handoffChat(chat.id, {
        focus: focus.trim() || undefined,
        after: latest.id,
        ...modelSettings(options, page.drafts.prompt),
      })
      const apart = options.own ?? options.beside
      const targetKey = apart
        ? pageOf({ documentId: result.documentId, conversationId: result.conversation.id })
        : doc.id
      book.adoptConversation(targetKey, result.conversation)
      apart?.change(result.conversation.id)
      setFocus('')
      setOpen(false)
      menu.onOpenChange(false)
      menu.refocus()
    } catch (error) {
      options.onError(errorMessage(error))
    } finally {
      setBusy(null)
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={toggle}>
      <Popover.Trigger
        ref={triggerRef}
        className={warm ? 'ai-context-trigger is-warm' : 'ai-context-trigger'}
        aria-label={`Context usage: ${title}`}
        title={title}
      >
        <svg
          className="ai-context-ring"
          width={ringSize}
          height={ringSize}
          viewBox={`0 0 ${ringSize} ${ringSize}`}
          aria-hidden="true"
        >
          <circle
            className="ai-context-track"
            cx={ringSize / 2}
            cy={ringSize / 2}
            r={ringRadius}
            strokeWidth={ringStroke}
          />
          <circle
            className="ai-context-fill"
            cx={ringSize / 2}
            cy={ringSize / 2}
            r={ringRadius}
            strokeWidth={ringStroke}
            strokeDasharray={ringCircumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          className="ai-menu-anchor"
          side={menu.side}
          align="end"
          sideOffset={6}
          collisionPadding={8}
        >
          <Popover.Popup className="menu ai-context-menu" aria-label="Context window">
            <div className="ai-context-head">
              <span>Context window</span>
              <strong className={warm ? 'is-warm' : undefined}>{pct}%</strong>
            </div>
            <div className="ai-context-bar" aria-hidden="true">
              <div
                className={warm ? 'ai-context-bar-fill is-warm' : 'ai-context-bar-fill'}
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="ai-context-meta">
              <span>
                {formatTokens(used)} / {formatTokens(limit)} tokens
              </span>
              {cached > 0 && (
                <span>
                  <span className="ai-context-cache-dot" aria-hidden="true" />
                  {cached}% cached
                </span>
              )}
            </div>
            <div className="ai-context-sep" />
            <input
              type="text"
              className="field ai-context-focus"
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
                disabled={!canCompact}
                onClick={() => void onCompact()}
              >
                <Shrink size={15} />
                <span>
                  <span>{busy === 'compact' ? 'Compacting…' : 'Compact now'}</span>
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
                disabled={!canHandoff}
                onClick={() => void onHandoff()}
              >
                <ArrowUpRight size={15} />
                <span>
                  <span>{busy === 'handoff' ? 'Starting fresh chat…' : 'Start fresh with summary'}</span>
                  <small>New chat with a clean brief; keeps this chat intact</small>
                </span>
              </button>
            </div>
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
