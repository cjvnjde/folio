import {
  AppWindow,
  Bot,
  Check,
  ChevronRight,
  Copy,
  FileText,
  Globe,
  ImageIcon,
  ListChecks,
  MessageCircleQuestionMark,
  Pencil,
  Plug,
  Scale,
  Search,
  Sparkles,
  Terminal,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import type { Activity, ActivityKind, CodeRun, Entry, ScreenSummary, ServerCall } from '../../api'
import { copyText } from '../../ui/clipboard'
import { notify } from '../../ui/Toasts'
import { useDone } from '../../ui/useDone'
import { addressOf } from '../../vault/address'
import { ShowEdits } from './Edits'
import { Plan } from './Plan'

const icons: Record<ActivityKind, LucideIcon> = {
  search: Search,
  web: Globe,
  read: FileText,
  write: Pencil,
  server: Plug,
  picture: ImageIcon,
  helper: Bot,
  plan: ListChecks,
  question: MessageCircleQuestionMark,
  code: Terminal,
  skill: Sparkles,
  app: AppWindow,
  decision: Scale,
}
const outcomes: Partial<Record<ServerCall['status'], string>> = {
  declined: 'Not allowed',
  failed: 'Failed',
  unknown: 'No answer',
}

function siteOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

function durationOf(ms?: number) {
  if (!ms || ms <= 0) return ''
  return ms < 100 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

function CopyCode({ code }: { code: string }) {
  const [copied, showCopied] = useDone()
  return (
    <button
      type="button"
      className="ai-code-copy"
      aria-label={copied ? 'Copied Python code' : 'Copy Python code'}
      title={copied ? 'Copied' : 'Copy Python code'}
      onClick={async () => {
        if (await copyText(code, notify)) showCopied()
      }}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  )
}

/** One sandboxed Python run. Expands inline to show inputs, code, and output. */
function CodeItem({ item, run, entries }: { item: Activity; run: CodeRun; entries: Entry[] }) {
  const { text, query, note } = item
  const failed = !!(run.timedOut || run.exitCode || note)
  const status = run.timedOut ? 'Timed out' : run.exitCode ? `Exit ${run.exitCode}` : note
  const elapsed = durationOf(run.durationMs)
  const hasOutput = !!(run.stdout || run.stderr)
  return (
    <li>
      <Terminal size={14} />
      <details className="ai-helped ai-code-row">
        <summary>
          {text} {query && `“${query}”`}{' '}
          {(status || elapsed) && (
            <small className="ai-code-meta">
              {status && <span className="ai-code-err">{status}</span>}
              {status && elapsed && ' · '}
              {elapsed}
            </small>
          )}{' '}
          <ChevronRight size={12} />
        </summary>
        <div className="ai-code-panel">
          {!!run.files?.length && (
            <div className="ai-code-files">
              <span>Inputs:</span>
              {run.files.map((filePath) => {
                const file = entries.find(
                  (entry) => !entry.deleted && entry.kind !== 'folder' && entry.path === filePath,
                )
                return file ? (
                  <a
                    key={filePath}
                    href={addressOf(file.id)}
                    data-preview={file.kind === 'note' ? filePath : undefined}
                  >
                    {filePath}
                  </a>
                ) : (
                  <span key={filePath}>{filePath}</span>
                )
              })}
            </div>
          )}
          {run.code && (
            <div className="ai-code-block">
              <CopyCode code={run.code} />
              <pre dir="ltr">{run.code}</pre>
            </div>
          )}
          {hasOutput && (
            <details className="ai-code-sub" open={failed || undefined}>
              <summary>
                {run.stderr && !run.stdout ? 'Error output' : 'Output'} <ChevronRight size={12} />
              </summary>
              {run.stdout && (
                <div className="ai-code-block is-output">
                  <pre dir="ltr">{run.stdout}</pre>
                </div>
              )}
              {run.stderr && (
                <div className="ai-code-block is-output is-stderr">
                  <pre dir="ltr">{run.stderr}</pre>
                </div>
              )}
            </details>
          )}
        </div>
      </details>
    </li>
  )
}

/** What another model did for the assistant. Its own list opens with a click. */
function Helper({ item, entries }: { item: Activity; entries: Entry[] }) {
  const { text, query, note, did = [] } = item
  const line = (
    <>
      {text} {query && `“${query}”`} {note && <small>{note}</small>}
    </>
  )
  return (
    <li>
      <Bot size={14} />
      {did.length ? (
        <details className="ai-helped">
          <summary>
            {line} <ChevronRight size={12} />
          </summary>
          <ul>
            {did.map((item, index) => (
              <Item key={index} item={item} entries={entries} />
            ))}
          </ul>
        </details>
      ) : (
        <span>{line}</span>
      )}
    </li>
  )
}

/** One bulk decision screening call. Expands inline to show matched and non-matched items. */
function DecisionItem({ item, screen }: { item: Activity; screen: ScreenSummary }) {
  const { text, query, note } = item
  const matched = screen.matched ?? []
  const other = screen.other ?? []
  const matchedCount = matched.length + (screen.matchedMore ?? 0)
  const otherCount = other.length + (screen.otherMore ?? 0)
  const hasDetails = matchedCount > 0 || otherCount > 0
  const line = (
    <>
      {text} {query && `“${query}”`} {note && <small>{note}</small>}
    </>
  )
  return (
    <li>
      <Scale size={14} />
      {hasDetails ? (
        <details className="ai-helped ai-screen-row">
          <summary>
            {line} <ChevronRight size={12} />
          </summary>
          <div className="ai-screen-panel">
            {matchedCount > 0 && (
              <div>
                <span className="ai-screen-yes">
                  {screen.matchedLabel || 'Yes'} ({matchedCount})
                </span>
                {matched.length > 0 && (
                  <>
                    {' · '}
                    {matched.join(', ')}
                    {screen.matchedMore ? `, +${screen.matchedMore} more` : ''}
                  </>
                )}
              </div>
            )}
            {otherCount > 0 && (
              <div>
                <span className="ai-screen-no">
                  {screen.otherLabel || 'No'} ({otherCount})
                </span>
                {other.length > 0 && (
                  <>
                    {' · '}
                    {other.join(', ')}
                    {screen.otherMore ? `, +${screen.otherMore} more` : ''}
                  </>
                )}
              </div>
            )}
          </div>
        </details>
      ) : (
        <span>{line}</span>
      )}
    </li>
  )
}

function Item({ item, entries }: { item: Activity; entries: Entry[] }) {
  const { kind, text, query, url, path, server, code, changes, screen } = item
  if (kind === 'helper') return <Helper item={item} entries={entries} />
  if (kind === 'code' && code) return <CodeItem item={item} run={code} entries={entries} />
  if (kind === 'decision' && screen) return <DecisionItem item={item} screen={screen} />
  if (kind === 'plan')
    return (
      <li>
        <Plan steps={item.steps} />
      </li>
    )
  const Icon = icons[kind]
  const file =
    path && entries.find((entry) => !entry.deleted && entry.kind !== 'folder' && entry.path === path)
  if (kind === 'skill') {
    const auto = item.note?.endsWith(' · auto') ?? false
    const label = (auto ? item.note!.slice(0, -' · auto'.length) : item.note) || path
    return (
      <li>
        <Icon size={14} />
        <span>
          {text}{' '}
          {file ? (
            <a href={addressOf(file.id)} data-preview={path}>
              {label}
            </a>
          ) : (
            label
          )}
          {auto && (
            <>
              {' '}
              <small>auto</small>
            </>
          )}
        </span>
      </li>
    )
  }
  const note = server ? outcomes[server.status] : item.note
  return (
    <li>
      <Icon size={14} />
      <span>
        {text} {query && `“${query}”`} {query && (path || url) && 'in '}
        {url && (
          <a href={url} title={url} target="_blank" rel="noreferrer">
            {siteOf(url)}
          </a>
        )}
        {file ? (
          <a href={addressOf(file.id)} data-preview={file.kind === 'note' ? path : undefined}>
            {path}
          </a>
        ) : (
          path
        )}
        {server && (
          <>
            <strong>{server.tool}</strong> of {server.server}
          </>
        )}{' '}
        {note && <small>{note}</small>}
        {server && server.arguments !== '{}' && <code dir="ltr">{server.arguments}</code>}
        {!!changes?.length && <ShowEdits changes={changes} />}
      </span>
    </li>
  )
}

/** What the assistant did, one line for each thing. */
export const DidList = ({ items = [], entries }: { items?: Activity[]; entries: Entry[] }) => (
  <ul>
    {items.map((item, index) => (
      <Item key={index} item={item} entries={entries} />
    ))}
  </ul>
)

/** One line about what the assistant does or did for an answer. A click opens the list. */
export function Did({
  items,
  label,
  cost,
  entries,
  open,
  toggle,
}: {
  items?: Activity[]
  label: string
  /** What the answer cost, below everything else. */
  cost?: ReactNode
  entries: Entry[]
  open: boolean
  toggle: (open: boolean) => void
}) {
  return (
    <details
      className="ai-changes ai-did"
      open={open}
      onToggle={(event) => event.currentTarget.open !== open && toggle(event.currentTarget.open)}
    >
      <summary>
        <span>{label}</span> <ChevronRight size={13} />
      </summary>
      <DidList {...{ items, entries }} />
      {cost}
    </details>
  )
}

/** How long an answer took, for the line about it. The time that the owner took is no work. */
export function worked(from: string, to: string, did: Activity[] = []) {
  const waited = did.reduce((sum, item) => sum + (item.waited ?? 0), 0)
  const seconds = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 1000) - waited)
  if (!Number.isFinite(seconds)) return 'What it did'
  if (seconds < 60) return `Worked for ${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `Worked for ${minutes} min`
  const rest = minutes % 60
  return `Worked for ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`
}
