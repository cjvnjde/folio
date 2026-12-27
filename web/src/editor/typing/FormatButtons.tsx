import { Bold, Code, Italic, Link, Strikethrough, Underline, type LucideIcon } from 'lucide-react'
import { useKeys } from '../../ui/commands'
import type { Format } from '../types'

export const formats = {
  bold: ['Bold', Bold],
  italic: ['Italic', Italic],
  underline: ['Underline', Underline],
  strike: ['Strikethrough', Strikethrough],
  code: ['Inline code', Code],
  link: ['Link', Link],
} satisfies Partial<Record<Format, [string, LucideIcon]>>
export type Inline = keyof typeof formats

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
  const { titled } = useKeys()
  return kinds.map((kind) => {
    const [label, Icon] = formats[kind]
    return (
      <button
        key={kind}
        title={titled(label, kind)}
        aria-label={label}
        aria-pressed={current?.includes(kind)}
        onClick={() => format(kind)}
      >
        <Icon size={16} />
      </button>
    )
  })
}
