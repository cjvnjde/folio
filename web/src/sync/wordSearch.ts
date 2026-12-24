// The server searches with the same rules, see internal/vault/search.go. Both
// have to pass the cases in wordSearch.cases.json.

/** Where a note has the words of a query. */
export interface WordMatch {
  /** 0 with the words as they were written, 1 with all of them, and more with every typo. */
  rank: number
  /** Negative if none of the words is in the text. */
  from: number
  /** The end of what is there. A word with typos has none. */
  to: number
}

interface Word {
  exact: RegExp
  fuzzy: (text: string) => { at: number; typos: number }
}

// Together, the words can have this many letters missing, added or different.
const maxTypos = 3

export const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

const lower = (code: number) => String.fromCodePoint(code).toLowerCase().codePointAt(0)!

// Myers' bit-vector distance for substrings. Read backwards so a match gives
// the start of the passage directly, even with inserted or missing letters.
function fuzzy(word: string): Word['fuzzy'] {
  const letters = Array.from(word, (letter) => lower(letter.codePointAt(0)!))
  const size = letters.length
  if (size < 4 || size > 32) return () => ({ at: -1, typos: 0 })
  const limit = Math.min(maxTypos, Math.floor(size / 3))
  // Most letters are in the table. The others are looked up once.
  const ascii = new Int32Array(128)
  const others = new Map<number, number>()
  const mask = (code: number) =>
    letters.reduce((bits, l, i) => (l === code ? bits | (1 << (size - 1 - i)) : bits), 0)
  for (let code = 0; code < 128; code++) ascii[code] = mask(lower(code))
  const last = 1 << (size - 1)
  return (text) => {
    let positive = -1,
      negative = 0,
      score = size,
      typos = limit,
      at = -1
    for (let i = text.length; i > 0;) {
      let code = text.charCodeAt(--i)
      let eq
      if (code < 128) eq = ascii[code]
      else {
        if (code >= 0xdc00 && code < 0xe000 && i > 0) {
          const pair = text.codePointAt(i - 1)!
          if (pair > 0xffff) {
            code = pair
            i--
          }
        }
        eq = others.get(code)
        if (eq === undefined) others.set(code, (eq = mask(lower(code))))
      }
      const v = eq | negative
      const h = (((eq & positive) + positive) ^ positive) | eq
      const plus = negative | ~(h | positive)
      const minus = positive & h
      if (plus & last) score++
      else if (minus & last) score--
      if (score <= typos) {
        at = i
        typos = score
      }
      positive = (minus << 1) | ~(v | (plus << 1))
      negative = (plus << 1) & v
    }
    return { at, typos }
  }
}

/** Finds the words of a query anywhere in a note, in any order. */
export class WordSearch {
  private readonly words: Word[]
  // The words as they were written, and any of them, each in a group of its own.
  private readonly phrase: RegExp
  private readonly any: RegExp

  constructor(query: string) {
    const written = query.split(/\s+/).filter(Boolean)
    const words = Array.from(new Map(written.map((word) => [word.toLowerCase(), word])).values())
    this.words = words.map((word) => ({ exact: new RegExp(escaped(word), 'iu'), fuzzy: fuzzy(word) }))
    this.phrase = new RegExp(written.map(escaped).join('[ \\t\\r\\n]+'), 'iu')
    this.any = new RegExp(words.map((word) => `(${escaped(word)})`).join('|'), 'giu')
  }

  /** Looks for every word in the text of a note or in its name. */
  match(name: string, text: string): WordMatch | undefined {
    if (!this.words.length) return
    let from = -1,
      to = 0,
      typos = 0,
      exact = 0
    for (const word of this.words) {
      const there = word.exact.exec(text)
      if (there) {
        if (!exact++) {
          from = there.index
          to = from + there[0].length
        }
        continue
      }
      if (word.exact.test(name)) continue
      const inText = word.fuzzy(text)
      const inName = word.fuzzy(name)
      const best = inName.at >= 0 && (inText.at < 0 || inName.typos < inText.typos) ? inName : inText
      typos += best.typos
      if (best.at < 0 || typos > maxTypos) return
      if (from < 0 && best === inText) from = to = best.at
    }
    let rank = typos && 1 + typos
    if (!typos && this.words.length > 1) {
      const phrase = this.phrase.exec(text)
      if (phrase) return { rank, from: phrase.index, to: phrase.index + phrase[0].length }
      if (!this.phrase.test(name)) rank = 1
    }
    return { rank, ...(exact > 1 ? this.densest(text) : { from, to }) }
  }

  // The first place with the most of the words close to each other.
  private densest(text: string) {
    const near: { from: number; to: number; word: number }[] = []
    let most = 0,
      best = { from: 0, to: 0 },
      count = 0
    for (const match of text.matchAll(this.any)) {
      if (count++ === 1000) break
      const from = match.index
      near.push({
        from,
        to: from + match[0].length,
        word: match.findIndex((part, i) => i > 0 && part != null),
      })
      while (from - near[0].from > 100) near.shift()
      const words = new Set(near.map((place) => place.word)).size
      if (words <= most) continue
      most = words
      best = { from: near[0].from, to: near[0].to }
    }
    return best
  }
}

/**
 * The line with what was found, or the lines if it goes over some. A long one is cut
 * between words, at most 55 characters before and 105 after.
 */
export function around(text: string, from: number, to: number) {
  const before = Array.from(
    text
      .slice(Math.max(0, from - 112), from)
      .split(/[\r\n]/)
      .at(-1)!,
  )
  const after = Array.from(text.slice(to, to + 212).split(/[\r\n]/, 1)[0])
  const start = before.slice(-55).join(''),
    end = after.slice(0, 105).join('')
  return (
    (before.length > 55 ? '…' + start.replace(/^[^ ]* /, '') : start) +
    text.slice(from, to) +
    (after.length > 105 ? end.replace(/ [^ ]*$/, '') + '…' : end)
  ).trim()
}
