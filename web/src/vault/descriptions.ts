import type { Document } from '../api'
import { startOf } from '../lib/text'
import { markdownSupport } from '../markdown/grammar'
import { plainText } from '../markdown/plain'
import { bodyStart, properties } from '../markdown/properties'
import { isProject } from './projects'

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' })
// Nobody writes a longer sentence, so the rest of a long note needn't be read.
const longest = 1400

/** What a note is for, in the words of its property `description`. */
export function descriptionOf(text: string) {
  return (
    properties(text)
      .fields.find((field) => field.name === 'description')
      ?.value.trim() ?? ''
  )
}

/** The first sentence of the first paragraph that has words. Headings and lists are none. */
function firstSentence(text: string) {
  const body = startOf(text.slice(bodyStart(text)), longest)
  const { topNode } = markdownSupport.language.parser.parse(body)
  for (const { from, to } of topNode.getChildren('Paragraph')) {
    const words = plainText(body.slice(from, to)).replaceAll('\n', ' ')
    for (const { segment } of sentences.segment(words)) return segment.trim()
  }
  return ''
}

/**
 * What a note says that it is for. A project note says it for its folder, and mostly begins with
 * it, so that nobody has to write it twice.
 */
export const purposeOf = (note: Pick<Document, 'kind' | 'path' | 'text'>) =>
  descriptionOf(note.text) || (isProject(note) ? firstSentence(note.text) : '')
