import type { Entry } from '../api'
import { markdownSupport } from '../markdown/grammar'
import { linkTarget, resolve, wikiTarget } from '../vault/links'
import { relative } from '../vault/paths'

/**
 * Keeps the links of a note working after files moved, as Rewrite in internal/links does
 * on the server. The note itself can have moved too.
 */
export function relink(text: string, from: string, to: string, before: Entry[], after: Entry[]) {
  const edits: { start: number; end: number; insert: string }[] = []
  function follow(start: number, end: number, wiki: boolean) {
    // The heading and the label stay as they are.
    const path = text.slice(start, end).split(wiki ? /[#|\\]/ : /[?#]/, 1)[0]
    const target = linkTarget(path, wiki)
    if (!path || /^(?:\w+:|\/\/)/.test(target)) return
    const found = resolve(target, wiki, from, before)
    if (found.length !== 1) return
    const now = resolve(target, wiki, to, after)
    if (now.length === 1 && now[0].id === found[0].id) return
    const entry = after.find(({ id, deleted }) => id === found[0].id && !deleted)
    if (!entry) return
    const insert = wiki ? wikiTarget(entry, to, after) : relative(to, entry.path)
    edits.push({ start, end: start + path.length, insert })
  }
  markdownSupport.language.parser.parse(text).iterate({
    enter({ name, from: start, to: end, node }) {
      if (name === 'Wiki' || name === 'WikiEmbed') follow(start + (name === 'Wiki' ? 2 : 3), end - 2, true)
      else if (name === 'URL' && /^(?:Link|Image|LinkReference)$/.test(node.parent?.name ?? '')) {
        const angle = text[start] === '<' ? 1 : 0
        follow(start + angle, end - angle, false)
      }
    },
  })
  return edits.reduceRight(
    (result, { start, end, insert }) => result.slice(0, start) + insert + result.slice(end),
    text,
  )
}
