import type { TokenizerAndRendererExtension } from 'marked'
import type { Tag } from '../api'
import { folded } from '../lib/text'

// The same rules as internal/links/tags.go: letters, digits, emoji, "_" and
// "-", with "/" between nested names, and more than a number.
const letters = String.raw`\p{L}\p{M}\p{N}\p{So}\u{1F3FB}-\u{1F3FF}\u200D_-`
const word = `[${letters}]+`
const whole = new RegExp(`^${word}(?:/${word})*$`, 'u')
const start = new RegExp(`${word}(?:/${word})*`, 'uy')
// Tells quickly whether a text can have any tag.
export const anyTag = new RegExp(`#${word}`, 'u')
// What can come right before the "#".
const before = /(?:^|[\s(){}"'“‘«„*_~|>]|==)$/u

const proper = (name: string) => /[\p{L}\p{N}\p{So}]/u.test(name) && /[^\p{N}/]/u.test(name)
export const validTag = (name: string) => whole.test(name) && proper(name)

// A tag being typed, up to the caret. Its "#" can still be escaped. One class
// and no group that repeats: with a group, a long tag that something follows
// takes minutes to give up.
export const typedTag = new RegExp(String.raw`\\?#[/${letters}]*$`, 'u')
export const canStartTag = (text: string, at: number) => before.test(text.slice(Math.max(0, at - 2), at))

// The name of the tag whose "#" is at this position.
export function tagAt(text: string, at: number) {
  if (!canStartTag(text, at)) return
  start.lastIndex = at + 1
  const name = start.exec(text)?.[0]
  return name && proper(name) ? name : undefined
}

// Tags in rendered Markdown. A name has nothing to escape.
export const tagMarkup: TokenizerAndRendererExtension = {
  name: 'tag',
  level: 'inline',
  start: (src) => src.indexOf('#'),
  tokenizer(src, before) {
    // The whole label of a link opens the link.
    if (src[0] !== '#' || this.lexer.state.inLink) return
    const last = before.at(-1)?.raw.slice(-2) ?? ''
    const name = tagAt(last + src, last.length)
    if (name) return { type: 'tag', raw: '#' + name, text: name }
  },
  renderer: ({ text }) => `<a data-tag="${text}">#${text}</a>`,
}

export function hasTag(name: string, group: string) {
  const [a, b] = [folded(name), folded(group)]
  return a === b || a.startsWith(b + '/')
}

export const withoutNotes = (tags: Tag[], ids: Set<string>) =>
  tags.flatMap(({ name, notes }) => {
    const rest = notes.filter((id) => !ids.has(id))
    return rest.length ? [{ name, notes: rest }] : []
  })

const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

// One entry per tag, as most notes spell it. Groups that only nested tags name
// are tags too: "trip/hiking" is also in "trip".
export function groupTags(tags: Tag[]): Tag[] {
  const groups = new Map<string, { names: Map<string, number>; notes: Set<string> }>()
  for (const { name, notes } of tags) {
    for (let end = name.length; end > 0; end = name.lastIndexOf('/', end - 1)) {
      const part = name.slice(0, end),
        key = folded(part)
      let group = groups.get(key)
      if (!group) groups.set(key, (group = { names: new Map(), notes: new Set() }))
      // A nested tag only decides the spelling of a group nobody uses alone.
      group.names.set(part, (group.names.get(part) ?? 0) + (end === name.length ? notes.length * 1000 : 1))
      for (const id of notes) group.notes.add(id)
    }
  }
  return [...groups.values()]
    .map(({ names, notes }) => ({
      name: [...names].reduce((a, b) => (b[1] > a[1] ? b : a))[0],
      notes: [...notes],
    }))
    .sort((a, b) => order.compare(a.name, b.name))
}

// The tags whose name, or a nested part of it, starts with the text. Those that
// only contain it come last.
export function matchTags(tags: Tag[], query: string) {
  const typed = folded(query)
  const rank = ({ name }: Tag) => {
    const lower = folded(name)
    if (lower.startsWith(typed)) return 0
    return lower.includes('/' + typed) ? 1 : lower.includes(typed) ? 2 : 3
  }
  return tags
    .map((tag) => ({ tag, rank: rank(tag) }))
    .filter((one) => one.rank < 3)
    .sort((a, b) => a.rank - b.rank)
    .map((one) => one.tag)
}

export const noteCount = (tag: Tag) => `${tag.notes.length} ${tag.notes.length === 1 ? 'note' : 'notes'}`
