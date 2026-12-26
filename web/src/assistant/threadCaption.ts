import type { Thread } from '../api'
import { isImageReference, isVideoReference } from '../editor/media/imageReference'

/** A short name for the passage a comment is on. */
export function threadCaption({ quote, visible }: Thread) {
  const text = quote.trimStart()
  if (isVideoReference(text)) return 'Video'
  if (/^<img\b/i.test(text) || isImageReference(text)) return 'Image'
  if (/^[^\n]*\|[^\n]*\n\s*\|?\s*:?-+:?\s*\|/.test(text)) return 'Table'
  if (/^(?:`{3,}|~{3,})mermaid\b/i.test(text)) return 'Mermaid diagram'
  if (/^(?:`{3,}|~{3,})[ \t]*folio-chart\b/.test(text)) return 'Chart'
  if (/^(?:(?:`{3,}|~{3,})html-embed\b|<iframe\b)/i.test(text)) return 'HTML preview'
  if (text.startsWith('$$')) return 'Equation'
  return visible || quote
}
