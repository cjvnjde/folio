import type { TokenizerObject } from 'marked'

const punctuation = /[\p{P}\p{S}]/u
const space = /\s|^$/

interface Delimiter {
  char: string
  from: number
  to: number
  length: number
  canOpen: boolean
  canClose: boolean
}

interface Match {
  type: 'em' | 'strong'
  to: number
}

interface Frame {
  from: number
  to: number
  text: string
  matches: Map<number, Match>
}

function charBefore(text: string, index: number) {
  if (index <= 0) return ''
  const code = text.charCodeAt(index - 1)
  if (code >= 0xdc00 && code <= 0xdfff && index > 1) return text.slice(index - 2, index)
  return text[index - 1]
}

function charAfter(text: string, index: number) {
  if (index >= text.length) return ''
  const code = text.charCodeAt(index)
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) return text.slice(index, index + 2)
  return text[index]
}

// CommonMark 0.31.2 Section 6.2 (process_emphasis) delimiter stack algorithm.
// Marked's built-in emStrong uses a single counter heuristic that disagrees with
// CommonMark (and @lezer/markdown) when mixed * / ** runs hit the multiple-of-3 rule.
function matchEmphasis(source: string): Map<number, Match> {
  const delims: Delimiter[] = []
  for (let i = 0; i < source.length;) {
    const char = source[i]
    if (char !== '*' && char !== '_') {
      i++
      continue
    }
    const from = i
    while (i < source.length && source[i] === char) i++
    const before = charBefore(source, from)
    const after = charAfter(source, i)
    const pBefore = punctuation.test(before)
    const pAfter = punctuation.test(after)
    const sBefore = space.test(before)
    const sAfter = space.test(after)
    const leftFlanking = !sAfter && (!pAfter || sBefore || pBefore)
    const rightFlanking = !sBefore && (!pBefore || sAfter || pAfter)
    const canOpen = leftFlanking && (char === '*' || !rightFlanking || pBefore)
    const canClose = rightFlanking && (char === '*' || !leftFlanking || pAfter)
    if (canOpen || canClose) delims.push({ char, from, to: i, length: i - from, canOpen, canClose })
  }

  const matches = new Map<number, Match>()
  const bottom: Record<string, number> = {}
  for (let closer = 0; closer < delims.length;) {
    const right = delims[closer]
    if (!right.canClose || right.from === right.to) {
      closer++
      continue
    }
    const key = `${right.char}:${right.length % 3}:${right.canOpen ? 1 : 0}`
    const min = bottom[key] ?? -1
    let opener = closer - 1
    for (; opener > min; opener--) {
      const left = delims[opener]
      if (left.char !== right.char || !left.canOpen || left.from === left.to) continue
      if (
        (left.canClose || right.canOpen) &&
        (left.length + right.length) % 3 === 0 &&
        (left.length % 3 !== 0 || right.length % 3 !== 0)
      )
        continue
      break
    }
    if (opener <= min) {
      bottom[key] = closer - 1
      if (!right.canOpen) right.from = right.to
      closer++
      continue
    }
    const left = delims[opener]
    const strong = left.to - left.from >= 2 && right.to - right.from >= 2
    const use = strong ? 2 : 1
    left.to -= use
    right.from += use
    matches.set(left.to, { type: strong ? 'strong' : 'em', to: right.from })
    for (let mid = opener + 1; mid < closer; mid++) delims[mid].from = delims[mid].to
    if (right.from === right.to) closer++
  }
  return matches
}

const frames: Frame[] = []
let cache = new Map<string, Map<number, Match>>()

function matchesFor(source: string) {
  let found = cache.get(source)
  if (!found) {
    if (cache.size >= 64) cache = new Map()
    cache.set(source, (found = matchEmphasis(source)))
  }
  return found
}

/** CommonMark-compliant emphasis tokenizer for Marked, matching the editor. */
export const emStrong: NonNullable<TokenizerObject['emStrong']> = function (src, maskedSrc) {
  if (src[0] !== '*' && src[0] !== '_') return
  const top = frames.at(-1)
  const reuse = !!top && top.text.length === maskedSrc.length && top.text.endsWith(src)
  const matches = reuse ? top.matches : matchesFor(maskedSrc)
  const offset = reuse ? top.from : 0
  const pos = offset + maskedSrc.length - src.length
  const match = matches.get(pos)
  if (!match || (reuse && match.to > top.to)) return
  const raw = src.slice(0, match.to - pos)
  const size = match.type === 'strong' ? 2 : 1
  const text = raw.slice(size, -size)
  frames.push({ from: pos + size, to: match.to - size, text, matches })
  try {
    return { type: match.type, raw, text, tokens: this.lexer.inlineTokens(text) }
  } finally {
    frames.pop()
  }
}
