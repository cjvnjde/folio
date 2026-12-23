import { Bold, Code, Italic, Link, Strikethrough, Underline, type LucideIcon } from 'lucide-react'
import { formatTitle } from '../editor/format'
import type { Format } from '../editor/types'

const formats = {
  bold: ['Bold', Bold],
  italic: ['Italic', Italic],
  underline: ['Underline', Underline],
  strike: ['Strikethrough', Strikethrough],
  code: ['Inline code', Code],
  link: ['Link', Link],
} satisfies Partial<Record<Format, [string, LucideIcon]>>
type Inline = keyof typeof formats

// Formats for selected text, in a note and in the prompt.
export function FormatButtons({
  kinds = Object.keys(formats) as Inline[],
  current,
  format,
}: {
  kinds?: Inline[]
  // What the selection already has, where that is known.
  current?: Format[]
  format: (kind: Format) => void
}) {
  return kinds.map((kind) => {
    const [label, Icon] = formats[kind]
    return (
      <button
        key={kind}
        title={formatTitle(kind, label)}
        aria-label={label}
        aria-pressed={current?.includes(kind)}
        onClick={() => format(kind)}
      >
        <Icon size={16} />
      </button>
    )
  })
}
