import { escaped } from '../lib/text'
import { oneForm } from '../vault/paths'

/**
 * Matches each word of a query, in a group of its own. Next to other words, one
 * or two letters would be in almost every word, so they count only at the start of one.
 * The text has to be in oneForm.
 */
export function wordPattern(query: string) {
  const words = oneForm(query).split(/\s+/).filter(Boolean)
  const parts = words
    .sort((a, b) => b.length - a.length)
    .map((word) => (words.length > 1 && word.length < 3 ? '(?<![\\p{L}\\p{N}])' : '') + escaped(word))
  return new RegExp(`(${parts.join('|')})`, 'iu')
}

/** Text with the words marked that were looked for. */
export function Marked({ text, pattern }: { text: string; pattern?: RegExp }) {
  if (!pattern) return text
  return oneForm(text)
    .split(pattern)
    .map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part))
}
