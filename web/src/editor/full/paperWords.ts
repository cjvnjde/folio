// The text of a PDF comes in pieces, with breaks and hyphens where the lines end. So words are
// found by their letters and numbers alone.

const sign = /[\p{L}\p{N}]/u

const lettersOf = (text: string) =>
  Array.from(text.normalize('NFKD').toLowerCase()).filter((letter) => sign.test(letter))

/** A place in the text: a piece of it and an offset there. */
export type Place = [piece: number, offset: number]

export interface Letters {
  text: string
  /** Where each letter comes from. */
  places: Place[]
}

export function readLetters(pieces: string[]): Letters {
  let text = ''
  const places: Place[] = []
  pieces.forEach((piece, index) => {
    let offset = 0
    for (const written of piece) {
      // A sign such as "ﬁ" stands for two letters.
      for (const letter of lettersOf(written)) {
        text += letter
        for (let unit = 0; unit < letter.length; unit++) places.push([index, offset])
      }
      offset += written.length
    }
  })
  return { text, places }
}

// Shorter ones are found by chance.
const shortest = 4

/** Where some words are in the text. An ellipsis stands for words that are left out. */
export function findWords({ text, places }: Letters, words: string): { from: Place; to: Place }[] {
  const found = []
  let start = 0
  for (const part of words.split(/…|\.{3}/)) {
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
    found.push({ from: places[from], to: [piece, offset + 1] as Place })
    start = from + length
  }
  return found
}

/** How many letters at the end of the text are the first ones of these. */
function endOf(text: string, letters: string) {
  for (let length = Math.min(letters.length - 1, text.length); length > 0; length--)
    if (text.endsWith(letters.slice(0, length))) return length
  return 0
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
