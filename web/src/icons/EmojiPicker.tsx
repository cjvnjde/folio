import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { Group } from 'unicode-emoji'
import {
  Apple,
  Bike,
  Cat,
  Flag,
  Hand,
  Hash,
  Lightbulb,
  LoaderCircle,
  Smile,
  Sparkles,
  Trophy,
} from 'lucide-react'
import { suggestEmoji } from '../api'
import { choices, findEmoji, searchEmoji, type Choice } from './emojiSearch'
import { keys } from '../ui/shortcuts'
import { keyboardClosed } from '../ui/typing'
import { errorMessage } from '../lib/errors'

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

// A click on something here leaves the caret in the search.
const keepFocus = (event: MouseEvent) => event.preventDefault()

const columns = 8
const batch = columns * 12
const none: Choice[] = []

// Emoji the chat model suggested for a query, kept only when known.
type Suggestions =
  { query: string; list: Choice[] } | { query: string; busy: true } | { query: string; error: string }

export function EmojiPicker({
  icon,
  select,
  suggest = false,
}: {
  icon: string
  select: (emoji: string) => void
  // The chat model can suggest emoji for a description.
  suggest?: boolean
}) {
  const id = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState<Group>()
  const [limit, setLimit] = useState(batch)
  const [cursor, setCursor] = useState(0)
  const [ai, setAI] = useState<Suggestions>()
  const asking = useRef<AbortController>(null)
  useEffect(() => () => asking.current?.abort(), [])
  const suggested = ai && 'list' in ai && ai.query === query.trim() && !group ? ai.list : none
  const results = useMemo(() => {
    if (group) return choices.filter((choice) => choice.group === group)
    const found = searchEmoji(query)
    if (!suggested.length) return found
    const shown = new Set(suggested)
    return [...suggested, ...found.filter((choice) => !shown.has(choice))]
  }, [group, query, suggested])

  async function askAI() {
    const text = query.trim()
    if (!text || asking.current) return
    const controller = new AbortController()
    asking.current = controller
    setAI({ query: text, busy: true })
    try {
      const emoji = await suggestEmoji(text, controller.signal)
      const list = [...new Set(emoji.map(findEmoji).filter((choice) => choice !== undefined))]
      setAI(
        list.length ? { query: text, list } : { query: text, error: 'No emoji suggested. Try other words.' },
      )
      setCursor(0)
      grid.current?.scrollTo({ top: 0 })
    } catch (error) {
      if (!controller.signal.aborted) setAI({ query: text, error: errorMessage(error) })
    } finally {
      if (asking.current === controller) asking.current = null
    }
  }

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
        autoFocus={!keyboardClosed()}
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
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && suggest) {
            event.preventDefault()
            void askAI()
            return
          }
          if (!results.length) return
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
      <div className="emoji-groups" role="group" aria-label="Emoji categories" onMouseDown={keepFocus}>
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
                if (!keyboardClosed()) searchInput.current?.focus()
              }}
            >
              <Glyph size={16} />
            </button>
          )
        })}
      </div>
      <div className="emoji-list">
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
              title={index < suggested.length ? `${item.description} · suggested by AI` : item.description}
              data-current={cursor === index || undefined}
              data-suggested={index < suggested.length || undefined}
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
        {suggest && query.trim() && !group && (
          <button
            className="emoji-ask"
            disabled={ai && 'busy' in ai}
            title={`Ask AI for emoji that fit “${query.trim()}” (${keys('Mod-Enter')})`}
            onClick={() => void askAI()}
          >
            {ai && 'busy' in ai ? (
              <LoaderCircle size={15} className="animate-spin" />
            ) : (
              <Sparkles size={15} />
            )}
            {ai && 'busy' in ai
              ? 'Asking AI…'
              : suggested.length
                ? `AI suggestions are shown first`
                : ai && 'error' in ai && ai.query === query.trim()
                  ? ai.error
                  : `Suggest emoji for “${query.trim()}”`}
          </button>
        )}
      </div>
    </>
  )
}
