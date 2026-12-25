import { ChevronRight, FileText, Globe, ImageIcon, Pencil, Plug, Search, type LucideIcon } from 'lucide-react'
import type { Activity, ActivityKind, Entry, ServerCall } from '../api'

const icons: Record<ActivityKind, LucideIcon> = {
  search: Search,
  web: Globe,
  read: FileText,
  write: Pencil,
  server: Plug,
  picture: ImageIcon,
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

function Item({ item, entries }: { item: Activity; entries: Entry[] }) {
  const { kind, text, query, url, path, server } = item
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
        )}
        {note && <small>{note}</small>}
        {server && server.arguments !== '{}' && <code dir="ltr">{server.arguments}</code>}
      </span>
    </li>
  )
}

/** One line about what the assistant does or did for an answer. A click opens the list. */
export function Did({
  items,
  label,
  entries,
  open,
  toggle,
}: {
  items: Activity[]
  label: string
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
      <ul>
        {items.map((item, index) => (
          <Item key={index} item={item} entries={entries} />
        ))}
      </ul>
    </details>
  )
}

/** How long an answer took, for the line about it. */
export function worked(from: string, to: string) {
  const seconds = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 1000))
  if (!Number.isFinite(seconds)) return 'What it did'
  if (seconds < 60) return `Worked for ${seconds} s`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `Worked for ${minutes} min`
  return `Worked for ${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
