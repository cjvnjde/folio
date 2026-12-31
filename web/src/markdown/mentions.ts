// A name after an "@", such as that of a file or an MCP server.

// What can be before the "@" of a name: a space, a dash, or a quote or bracket of any language.
const opening = String.raw`(?:^|[\s"'–—\p{Ps}\p{Pi}\p{Pf}])`
const unfinished = new RegExp(`${opening}@([^\\n@]*)$`, 'u')
const after = /[\s,;:!?"'*~–—…、。，；：！？\p{Pe}\p{Pi}\p{Pf}]/u

/** What is written after an "@" at the end of a text, which can become a name. */
export const startedName = (text: string) => (text.includes('@') ? unfinished.exec(text)?.[1] : undefined)

interface Named<T> {
  from: number
  to: number
  named: T
}

/**
 * The names in a text that stand for something. The longest one counts, up to a length of
 * `longest`. Where `skip` says so, a sigil ("@" or "/") is not the start of a name.
 */
export function namesIn<T>(
  text: string,
  longest: number,
  find: (name: string) => T | undefined,
  skip: (at: number) => boolean = () => false,
  sigil = '@',
) {
  const found: Named<T>[] = []
  if (!longest || !text.includes(sigil)) return found
  const mark = sigil.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const start = new RegExp(`${opening}(?:[*~]+|<u>)?${mark}`, 'gu')
  while (start.exec(text)) {
    const from = start.lastIndex - sigil.length
    if (skip(from)) continue
    const limit = Math.min(text.length, from + sigil.length + longest)
    let match: Named<T> | undefined
    for (let end = from + sigil.length + 1; end <= limit; end++) {
      const next = text[end]
      if (
        next &&
        !after.test(next) &&
        !(next === '.' && !/\w/.test(text[end + 1] ?? '')) &&
        !text.startsWith('</u>', end)
      )
        continue
      const named = find(text.slice(from + sigil.length, end))
      if (named !== undefined) match = { from, to: end, named }
      if (next === '\n') break
    }
    if (!match) continue
    found.push(match)
    start.lastIndex = match.to
  }
  return found
}
