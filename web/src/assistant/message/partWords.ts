import type { Entry } from '../../api'
import { imageTarget } from '../../editor/media/imageReference'
import { markdownSupport } from '../../markdown/grammar'
import { findAgain, matches, type Quoted } from '../../markdown/passages'
import { plainText } from '../../markdown/plain'
import { imagePath } from '../../vault/fileTypes'
import { codeAt } from './codeAt'

/** The words of a part on one line. A picture has none. */
export const partWords = ({ quote, place = '', file }: Quoted) =>
  (file ? quote || place : plainText(quote).trim() || quote).replace(/\s+/g, ' ').trim()

interface PartBlock {
  text: string
  look?: 'heading' | 'item' | 'code'
}

/** All words of a part, as paragraphs without the signs of Markdown. `note` is the text of the note. */
export function partBlocks(part: Quoted, note: string): PartBlock[] {
  const { quote, file } = part
  // The words of a file are not Markdown.
  if (file) return [{ text: quote }]
  const { parser } = markdownSupport.language
  const at = findAgain(note, part)
  if (matches(note, at) && codeAt(parser.parse(note), at.from + 1)) return [{ text: quote, look: 'code' }]
  const blocks: PartBlock[] = []
  for (let node = parser.parse(quote).topNode.firstChild; node; node = node.nextSibling) {
    const { name, from, to } = node
    if (name === 'FencedCode') {
      const text = node.getChildren('CodeText').map(({ from, to }) => quote.slice(from, to))
      blocks.push({ text: text.join(''), look: 'code' })
      continue
    }
    const text = plainText(quote.slice(from, to))
    if (name.endsWith('List'))
      blocks.push(...text.split('\n').map((text) => ({ text, look: 'item' as const })))
    else blocks.push({ text, ...(/Heading/.test(name) && { look: 'heading' as const }) })
  }
  const shown = blocks.filter(({ text }) => text.trim())
  return shown.length ? shown : [{ text: quote }]
}

/** What is selected in a note. A picture goes along as one, and not as its Markdown. */
export function selectedPart(part: Quoted, path: string, entries: Entry[]): Quoted {
  const picture = part.file ? undefined : imageTarget(part.quote, path, entries, imagePath)
  return picture ? { from: 0, to: 0, quote: '', file: picture.entry.id, image: true } : part
}
