import { bodyStart } from '../markdown/properties'
import { withBlocks, withFootnotes, type WritePage } from '../editor/render/source'

/** What the fence of a web page says in a PDF, which has only its name. */
export const named = 'pdf-name'

/** What a web page calls itself. */
export function pageName(html: string) {
  const page = new DOMParser().parseFromString(html, 'text/html')
  return page.title.trim() || page.querySelector('h1')?.textContent.trim() || 'Interactive page'
}

// The title of a frame, or that of the page in it.
function frameName(source: string) {
  const frame = new DOMParser().parseFromString(source, 'text/html').querySelector('iframe')
  return frame?.title.trim() || pageName(frame?.srcdoc ?? '')
}

// Words that neither Markdown nor HTML reads as something else.
const literal = (text: string) =>
  text.replace(/\s+/g, ' ').replace(/[^\p{L}\p{M}\p{N} ]/gu, (char) => `&#${char.codePointAt(0)};`)
const nameOnly: WritePage = (source, isFrame) =>
  `<span data-fence="${named}">${literal(isFrame ? frameName(source) : pageName(source))}</span>`

/**
 * The Markdown of a note as a PDF shows it: without its properties and comments, and with the
 * footnotes at its end.
 */
export function printed(note: string) {
  const lines = note.replace(/\r\n?/g, '\n')
  return withFootnotes(withBlocks(lines.slice(bodyStart(lines)), nameOnly))
}
