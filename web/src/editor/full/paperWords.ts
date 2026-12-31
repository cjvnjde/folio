// The text of a PDF comes in pieces, with breaks and hyphens where the lines end. So words are
// found by their letters and numbers alone.

const sign = /[\p{L}\p{N}]/u
const accent = /\p{M}/u

const lettersOf = (text: string) =>
  Array.from(text.normalize('NFKD').toLowerCase()).filter((letter) => sign.test(letter))

/** A place in the text: a piece of it and an offset there. */
type Place = [piece: number, offset: number]

interface Letters {
  text: string
  /** Where each letter comes from. */
  places: Place[]
  /** Which letters begin a word. */
  starts: Set<number>
}

export function readLetters(pieces: string[]): Letters {
  let text = ''
  const places: Place[] = []
  const starts = new Set<number>()
  pieces.forEach((piece, index) => {
    let offset = 0
    let inWord = false
    for (const written of piece) {
      const isLetter = sign.test(written)
      if (isLetter && !inWord) starts.add(text.length)
      inWord = isLetter || (inWord && accent.test(written))
      // A sign such as "ﬁ" stands for two letters.
      for (const letter of lettersOf(written)) {
        text += letter
        for (let unit = 0; unit < letter.length; unit++) places.push([index, offset])
      }
      offset += written.length
    }
  })
  return { text, places, starts }
}

// Shorter ones are found by chance.
const shortest = 4
const ellipsis = /…|\.{3}/

/** All places of the first words of a quote in the text, by the letters before them. */
function placesOf(text: string, words: string) {
  const letters = words
    .split(ellipsis)
    .map((part) => lettersOf(part).join(''))
    .find(({ length }) => length >= shortest)
  const found = []
  if (letters)
    for (let at = text.indexOf(letters); at >= 0; at = text.indexOf(letters, at + letters.length))
      found.push({ from: at, to: at + letters.length })
  return found
}

/** Whether the text has some words more than once, so that they don't tell which place is meant. */
export const isRepeated = ({ text }: Letters, words: string) => placesOf(text, words).length > 1

/**
 * Where some words are in the text. An ellipsis stands for words that are left out. Of several
 * places, the one that has a chosen letter counts, or else the first.
 */
export function findWords({ text, places }: Letters, words: string, chosen: number[] = []) {
  const found: { from: Place; to: Place }[] = []
  const meant = placesOf(text, words).find(({ from, to }) => chosen.some((at) => at >= from && at < to))
  let start = meant?.from ?? 0
  for (const part of words.split(ellipsis)) {
    const letters = lettersOf(part).join('')
    if (letters.length < shortest) continue
    let from = text.indexOf(letters, start)
    let length = letters.length
    if (from < 0) {
      // They go on in the next page.
      length = endOf(text, letters)
      if (length < 5 * shortest) continue
      from = text.length - length
    }
    const [piece, offset] = places[from + length - 1]
    found.push({ from: places[from], to: [piece, offset + 1] })
    start = from + length
  }
  return found
}

/**
 * All places of words that someone searched for. If they are not there together, it is where each
 * of them is. Without the spaces, only the start of a word tells it from letters that meet by chance.
 */
export function findSearched({ text, places, starts }: Letters, words: string) {
  const find = (words: string) => {
    const letters = lettersOf(words).join('')
    const found: number[] = []
    if (letters)
      for (let at = text.indexOf(letters); at >= 0; at = text.indexOf(letters, at + 1))
        if (starts.has(at)) found.push(at)
    return found.map((at) => {
      const [piece, offset] = places[at + letters.length - 1]
      return { at, from: places[at], to: [piece, offset + 1] as Place }
    })
  }
  const together = find(words)
  if (together.length) return together
  return words
    .split(/\s+/)
    .filter(({ length }) => length > 1)
    .flatMap(find)
    .toSorted((a, b) => a.at - b.at)
}

/** How many letters at the end of the text are the first ones of these. */
function endOf(text: string, letters: string) {
  for (let length = Math.min(letters.length - 1, text.length); length > 0; length--)
    if (text.endsWith(letters.slice(0, length))) return length
  return 0
}

/** The text of a page with a break where each of its lines ends. */
export function linesOf(layer: Element) {
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let text = ''
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (node instanceof Text) text += node.data
    else if (node.nodeName === 'BR') text += '\n'
  }
  return text
}

/**
 * Selected text without the breaks of its lines. A hyphen at the end of a line stays only in a
 * word that the page has with one elsewhere too.
 */
export function joinLines(selected: string, page = '') {
  const known = page.toLowerCase()
  return selected
    .replace(/([\p{L}\p{N}]+)[-\u00ad\u2010]\s*\n\s*([\p{L}\p{N}]+)/gu, (_, start: string, end: string) => {
      const whole = `${start}-${end}`
      const divided = /^\p{Ll}/u.test(end) && !known.includes(whole.toLowerCase())
      return divided ? start + end : whole
    })
    .replace(/\u00ad/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Selected text with the rest of the words that it starts or ends in. */
export function wholeWords(before: string, selected: string, after: string) {
  const start = /^[\p{L}\p{N}]/u.test(selected) ? /[\p{L}\p{N}]*$/u.exec(before)![0] : ''
  const end = /[\p{L}\p{N}]$/u.test(selected) ? /^[\p{L}\p{N}]*/u.exec(after)![0] : ''
  return start + selected + end
}
