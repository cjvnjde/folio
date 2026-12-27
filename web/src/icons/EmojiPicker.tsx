import { useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { Group } from 'unicode-emoji'
import {
  Apple,
  Bike,
  Cat,
  Flag,
  Hand,
  Hash,
  Image as Picture,
  Lightbulb,
  LoaderCircle,
  Pencil,
  Smile,
  Sparkles,
  Trophy,
  WandSparkles,
} from 'lucide-react'
import { suggestEmoji, type Entry } from '../api'
import { choices, findEmoji, searchEmoji, type Choice } from './emojiSearch'
import { forInputMethod } from '../ui/inputMethod'
import { keys } from '../ui/shortcuts'
import { keyboardClosed } from '../ui/typing'
import { useHold } from '../ui/useHold'
import { errorMessage } from '../lib/errors'
import type { Painter } from './usePainting'
import { searchOwnIcons, type OwnIcon } from './ownIcons'
import { IconImage, type PictureSource } from './pageIcons'
import { step } from './steps'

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
// More of them would push the emoji away.
const firstOwn = columns * 3
const own = 'own'
type Category = Group | typeof own

// Emoji the chat model suggested for a query, kept only when known.
type Suggestions =
  { query: string; list: Choice[] } | { query: string; busy: true } | { query: string; error: string }

export function EmojiPicker({
  icon,
  image,
  own: icons,
  vault,
  select,
  edit,
  suggest = false,
  paint,
  painting,
}: {
  icon: string
  image?: Entry
  /** The pictures that the owner has for icons. */
  own: OwnIcon[]
  vault: PictureSource
  select: (icon: string | Entry) => void
  edit: (icon: OwnIcon) => void
  // The chat model can suggest emoji for a description.
  suggest?: boolean
} & Painter) {
  const id = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category>()
  const [limit, setLimit] = useState(batch)
  const [chosen, setCursor] = useState(0)
  const [ai, setAI] = useState<Suggestions>()
  const asking = useRef<AbortController>(null)
  useEffect(() => () => asking.current?.abort(), [])
  // The last of the owner's icons can be deleted while only they show.
  const group = category === own && !icons.length ? undefined : category
  const shownOwn = useMemo(() => {
    if (group) return group === own ? icons : []
    return query.trim() ? searchOwnIcons(query, icons) : icons.slice(0, firstOwn)
  }, [group, query, icons])
  const suggested = ai && 'list' in ai && ai.query === query.trim() && !group ? ai.list : none
  const results = useMemo(() => {
    if (group === own) return none
    if (group) return choices.filter((choice) => choice.group === group)
    const found = searchEmoji(query)
    if (!suggested.length) return found
    const shown = new Set(suggested)
    return [...suggested, ...found.filter((choice) => !shown.has(choice))]
  }, [group, query, suggested])
  const count = shownOwn.length + results.length
  // An icon of the owner can be deleted meanwhile, also the last one.
  const cursor = Math.min(chosen, Math.max(0, count - 1))
  const busy = painting && !painting.error
  // What the line below the icons would paint. It also shows what became of the last one.
  const description = group ? '' : query.trim() || (painting?.description ?? '')

  // The owner can look for something else before AI is done. The cursor stays there then.
  const stillSearches = (text: string) => searchInput.current?.value.trim() === text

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
      if (!stillSearches(text)) return
      // Past the owner's icons, where the first suggestion is.
      setCursor(searchOwnIcons(text, icons).length)
      grid.current?.scrollTo({ top: 0 })
    } catch (error) {
      if (!controller.signal.aborted) setAI({ query: text, error: errorMessage(error) })
    } finally {
      if (asking.current === controller) asking.current = null
    }
  }

  async function paintIcon() {
    if (!paint || !description || busy) return
    grid.current?.scrollTo({ top: 0 })
    await paint(description)
    if (stillSearches(query.trim())) setCursor(0)
  }
  // On a touchscreen nothing hovers, so an icon is held for its pencil.
  const hold = useHold((target) => {
    const index = target.closest<HTMLElement>('[data-own]')?.dataset.own
    if (index) edit(shownOwn[+index])
  })

  function choose(index: number) {
    if (index < shownOwn.length) select(shownOwn[index].entry)
    else select(results[index - shownOwn.length].item.emoji)
  }

  function filter(value: string, category?: Category) {
    setQuery(value)
    setCategory(category)
    setLimit(batch)
    setCursor(0)
    grid.current!.scrollTop = 0
  }

  function show(category: Category) {
    filter('', category === group ? undefined : category)
    if (!keyboardClosed()) searchInput.current?.focus()
  }

  const ownIcon = (one: OwnIcon, index: number) => (
    <span key={one.entry.hash || one.entry.id} className="own-icon" data-own={index}>
      <button
        id={`${id}-${index}`}
        role="option"
        tabIndex={-1}
        aria-selected={!!image && (one.entry.id === image.id || one.entry.hash === image.hash)}
        aria-label={one.name}
        title={one.name}
        data-current={cursor === index || undefined}
        onClick={() => select(one.entry)}
      >
        <IconImage asset={one.entry} vault={vault} />
      </button>
      <button
        className="own-edit"
        tabIndex={cursor === index ? 0 : -1}
        aria-label={`Edit ${one.name}`}
        title="Edit icon"
        onClick={() => edit(one)}
      >
        <Pencil size={11} />
      </button>
    </span>
  )

  return (
    <>
      <input
        ref={searchInput}
        autoFocus={!keyboardClosed()}
        aria-label="Search icons"
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        aria-expanded={count > 0}
        aria-controls={id}
        aria-activedescendant={count ? `${id}-${cursor}` : undefined}
        placeholder="Search icons…"
        value={query}
        onChange={(event) => filter(event.target.value)}
        onKeyDown={(event) => {
          if (forInputMethod(event)) return
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && suggest) {
            event.preventDefault()
            void askAI()
            return
          }
          if (!count) return
          if (event.key === 'Enter') {
            event.preventDefault()
            choose(cursor)
            return
          }
          const { selectionStart, selectionEnd } = event.currentTarget
          if (
            event.key !== 'ArrowDown' &&
            event.key !== 'ArrowUp' &&
            !(event.key === 'ArrowLeft' && selectionEnd === 0) &&
            !(event.key === 'ArrowRight' && selectionStart === query.length)
          )
            return
          event.preventDefault()
          const next = step(cursor, event.key, [shownOwn.length, results.length], columns)
          setCursor(next)
          if (next - shownOwn.length >= limit) setLimit(limit + batch)
          requestAnimationFrame(() =>
            grid.current?.querySelector('[data-current]')?.scrollIntoView({ block: 'nearest' }),
          )
        }}
      />
      <div className="emoji-groups" role="group" aria-label="Icon categories" onMouseDown={keepFocus}>
        {icons.length > 0 && (
          <button
            title="Your icons"
            aria-label="Your icons"
            aria-pressed={group === own}
            onClick={() => show(own)}
          >
            <Picture size={16} />
          </button>
        )}
        {(Object.keys(groups) as Group[]).map((category) => {
          const [Glyph, label] = groups[category]
          return (
            <button
              key={category}
              title={label}
              aria-label={label}
              aria-pressed={category === group}
              onClick={() => show(category)}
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
          aria-label="Icons"
          onScroll={({ currentTarget: el }) => {
            if (limit < results.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 160)
              setLimit(limit + batch)
          }}
        >
          {(shownOwn.length > 0 || (busy && !group)) && (
            <div className="own-icons" role="group" aria-label="Your icons" {...hold}>
              {!group && (
                <h3>
                  Yours
                  {shownOwn.length < icons.length && !query.trim() && (
                    <button onMouseDown={keepFocus} onClick={() => show(own)}>
                      All {icons.length}
                    </button>
                  )}
                </h3>
              )}
              {busy && !group && <span className="own-icon painting" />}
              {shownOwn.map(ownIcon)}
            </div>
          )}
          {!group && results.length > 0 && (shownOwn.length > 0 || busy) && <h3>Emoji</h3>}
          {results.slice(0, limit).map(({ item }, place) => {
            const index = shownOwn.length + place
            return (
              <button
                key={item.emoji}
                id={`${id}-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={!image && icon === item.emoji}
                aria-label={item.description}
                title={place < suggested.length ? `${item.description} · suggested by AI` : item.description}
                data-current={cursor === index || undefined}
                data-suggested={place < suggested.length || undefined}
                onClick={() => select(item.emoji)}
              >
                {item.emoji}
              </button>
            )
          })}
          {!count && !busy && (
            <p className="muted" role="status">
              No matching icons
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
            <span>
              {ai && 'busy' in ai
                ? 'Asking AI…'
                : suggested.length
                  ? `AI suggestions are shown first`
                  : ai && 'error' in ai && ai.query === query.trim()
                    ? ai.error
                    : `Suggest emoji for “${query.trim()}”`}
            </span>
          </button>
        )}
        {paint && description && (
          <button
            className="emoji-ask"
            disabled={!!busy}
            title={`Have AI paint an icon of “${busy ? painting.description : description}”`}
            onClick={() => void paintIcon()}
          >
            {busy ? <LoaderCircle size={15} className="animate-spin" /> : <WandSparkles size={15} />}
            <span>
              {busy
                ? `Painting “${painting.description}”…`
                : painting?.error && painting.description === description
                  ? painting.error
                  : `Paint “${description}”`}
            </span>
          </button>
        )}
      </div>
    </>
  )
}
