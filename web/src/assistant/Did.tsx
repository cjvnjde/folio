import {
  Bot,
  ChevronRight,
  FileText,
  Globe,
  ImageIcon,
  ListChecks,
  MessageCircleQuestionMark,
  Pencil,
  Plug,
  Search,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import type { Activity, ActivityKind, Entry, ProposedEdit, ServerCall } from '../api'
import { Changes } from './Edits'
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

/** What changed in the open note, and its path. */
interface Changed {
  path: string
  edits: ProposedEdit[]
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

function Item({ item, entries, edits }: { item: Activity; entries: Entry[]; edits?: ProposedEdit[] }) {
  const { kind, text, query, url, path, server } = item
  if (kind === 'helper') return <Helper item={item} entries={entries} />
  if (kind === 'plan')
    return (
      <li>
        <Plan steps={item.steps} />
      </li>
    )
  const Icon = icons[kind]
  const file = path && entries.find((entry) => !entry.deleted && entry.path === path)
  const note = server ? outcomes[server.status] : item.note
  return (
    <li>
      <Icon size={14} />
      <span>
        {text} {query && `“${query}”`} {query && path && 'in '}
        {url && (
          <a href={url} title={url} target="_blank" rel="noreferrer">
            {siteOf(url)}
          </a>
        )}
        {file ? (
          <a
            href={`/n/${encodeURIComponent(file.id)}`}
            data-preview={file.kind === 'note' ? path : undefined}
          >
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
        {edits && (
          <div className="ai-edits">
            <Changes edits={edits} />
          </div>
        )}
      </span>
    </li>
  )
}

/** One line about what the assistant does or did for an answer. A click opens the list. */
export function Did({
  items = [],
  label,
  changes,
  cost,
  entries,
  open,
  toggle,
}: {
  items?: Activity[]
  label: string
  changes?: Changed
  /** What the answer cost, below everything else. */
  cost?: ReactNode
  entries: Entry[]
  open: boolean
  toggle: (open: boolean) => void
}) {
  const wrote = changes
    ? items.findLastIndex(({ kind, path }) => kind === 'write' && path === changes.path)
    : -1
  return (
    <details
      className="ai-changes ai-did"
      open={open}
      onToggle={(event) => event.currentTarget.open !== open && toggle(event.currentTarget.open)}
    >
      <summary>
        <span>{label}</span> <ChevronRight size={13} />
      </summary>
      <ul>
        {items.map((item, index) => (
          <Item
            key={index}
            item={item}
            entries={entries}
            edits={index === wrote ? changes?.edits : undefined}
          />
        ))}
        {changes && wrote < 0 && (
          // The note has another name now, or the answer is an old one.
          <Item item={{ kind: 'write', text: 'Edited this note' }} entries={entries} edits={changes.edits} />
        )}
      </ul>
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
