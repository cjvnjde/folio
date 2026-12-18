import { useId, useMemo, useRef, useState } from 'react'
import { getEmojis, type Emoji, type Group } from 'unicode-emoji'
import { Apple, Bike, Cat, Flag, Hand, Hash, Lightbulb, Smile, Trophy } from 'lucide-react'

const groups = {
  'smileys-emotion': [Smile, 'Smileys and emotion'],
  'people-body': [Hand, 'People and body'],
  'animals-nature': [Cat, 'Animals and nature'],
  'food-drink': [Apple, 'Food and drink'],
  'travel-places': [Bike, 'Travel and places'],
  activities: [Trophy, 'Activities'],
  objects: [Lightbulb, 'Objects'],
  symbols: [Hash, 'Symbols'],
  flags: [Flag, 'Flags'],
} as const

const normalize = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
const choices: { item: Emoji; group: Group; text: string }[] = []
for (const base of getEmojis()) {
  const words = normalize(`${base.subgroup} ${base.keywords.join(' ')}`)
  function add(item: Emoji) {
    choices.push({
      item,
      group: base.group,
      text: `${item.emoji} ${normalize(item.description)} ${words}`,
    })
  }
  add(base)
  base.variations?.forEach(add)
}

const columns = 8
const batch = columns * 12

export default function EmojiPicker({ icon, select }: { icon: string; select: (emoji: string) => void }) {
  const id = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<Group>()
  const [limit, setLimit] = useState(batch)
  const [cursor, setCursor] = useState(0)
  const results = useMemo(() => {
    if (group) return choices.filter((choice) => choice.group === group)
    const search = normalize(query.trim())
    if (!search) return choices
    const terms = search.split(/\s+/)
    return choices.filter(({ text }) => terms.every((term) => text.includes(term)))
  }, [group, query])

  function filter(value: string, category?: Group) {
    setQuery(value)
    setGroup(category)
    setLimit(batch)
    setCursor(0)
    grid.current!.scrollTop = 0
  }

  return (
    <>
      <input
        ref={searchInput}
        autoFocus
        aria-label="Search emoji"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        aria-expanded={results.length > 0}
        aria-controls={id}
        aria-activedescendant={results.length ? `${id}-${cursor}` : undefined}
        placeholder="Search emoji…"
        value={query}
        onChange={(event) => filter(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || !results.length) return
          if (event.key === 'Enter') {
            event.preventDefault()
            select(results[cursor].item.emoji)
            return
          }
          const { selectionStart, selectionEnd } = event.currentTarget
          let step: number
          if (event.key === 'ArrowDown') step = columns
          else if (event.key === 'ArrowUp') step = -columns
          else if (event.key === 'ArrowLeft' && selectionEnd === 0) step = -1
          else if (event.key === 'ArrowRight' && selectionStart === query.length) step = 1
          else return
          event.preventDefault()
          const next = Math.max(0, Math.min(cursor + step, results.length - 1))
          setCursor(next)
          if (next >= limit) setLimit(limit + batch)
          requestAnimationFrame(() => grid.current?.children[next]?.scrollIntoView({ block: 'nearest' }))
        }}
      />
      <div className="emoji-groups" role="group" aria-label="Emoji categories">
        {(Object.keys(groups) as Group[]).map((category) => {
          const [Glyph, label] = groups[category]
          return (
            <button
              key={category}
              title={label}
              aria-label={label}
              aria-pressed={category === group}
              onClick={() => {
                filter('', category === group ? undefined : category)
                searchInput.current?.focus()
              }}
            >
              <Glyph size={16} />
            </button>
          )
        })}
      </div>
      <div
        ref={grid}
        className="emoji-choices"
        id={id}
        role="listbox"
        aria-label="Emoji"
        onScroll={({ currentTarget: el }) => {
          if (limit < results.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 160)
            setLimit(limit + batch)
        }}
      >
        {results.slice(0, limit).map(({ item }, index) => (
          <button
            key={item.emoji}
            id={`${id}-${index}`}
            role="option"
            tabIndex={-1}
            aria-selected={icon === item.emoji}
            aria-label={item.description}
            title={item.description}
            data-current={cursor === index || undefined}
            onClick={() => select(item.emoji)}
          >
            {item.emoji}
          </button>
        ))}
        {!results.length && (
          <p className="muted" role="status">
            No matching emoji
          </p>
        )}
      </div>
    </>
  )
}
