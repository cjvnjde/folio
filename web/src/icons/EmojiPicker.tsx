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
import {
  baseOf,
  choices,
  emojiForTone,
  findEmoji,
  searchEmoji,
  toneChoices,
  type Choice,
} from './emojiSearch'
import type { SkinTone } from './emojiState'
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
const noOwn: OwnIcon[] = []
const noRecent: string[] = []
// More of them would push the emoji away.
const firstOwn = columns * 3
const own = 'own'
type Category = Group | typeof own

// Emoji the chat model suggested for a query, kept only when known.
type Suggestions =
  { query: string; list: Choice[] } | { query: string; busy: true } | { query: string; error: string }

interface ToneMenu {
  choice: Choice
  options: ReturnType<typeof toneChoices>
  top: number
  left: number
  below: boolean
  cursor: number
}

const shownItem = (choice: Choice, skinTone: SkinTone) =>
  choice.variant ? choice.item : emojiForTone(choice, skinTone)

export function EmojiPicker({
  icon = '',
  image,
  own: icons = noOwn,
  vault,
  select,
  edit,
  suggest = false,
  skinTone = '',
  recent = noRecent,
  initialQuery = '',
  placeholder = 'Search icons…',
  paint,
  painting,
}: {
  icon?: string
  image?: Entry
  /** The pictures that the owner has for icons. */
  own?: OwnIcon[]
  vault?: PictureSource
  select: (icon: string | Entry) => void
  edit?: (icon: OwnIcon) => void
  // The chat model can suggest emoji for a description.
  suggest?: boolean
  skinTone?: SkinTone
  /** Recently picked emoji, shown at the top while browsing. */
  recent?: string[]
  initialQuery?: string
  placeholder?: string
} & Painter) {
  const id = useId()
  const searchInput = useRef<HTMLInputElement>(null)
  const listBox = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState(initialQuery)
  const [category, setCategory] = useState<Category>()
  const [limit, setLimit] = useState(batch)
  const [chosen, setCursor] = useState(0)
  const [ai, setAI] = useState<Suggestions>()
  const [toneMenu, setToneMenu] = useState<ToneMenu | null>(null)
  const asking = useRef<AbortController>(null)
  useEffect(() => () => asking.current?.abort(), [])
  useEffect(() => {
    if (!toneMenu) return
    const close = (event: PointerEvent) => {
      if (!(event.target as Element | null)?.closest('.emoji-tones')) setToneMenu(null)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      setToneMenu(null)
    }
    document.addEventListener('pointerdown', close, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', close, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [toneMenu])

  // The last of the owner's icons can be deleted while only they show.
  const group = category === own && !icons.length ? undefined : category
  const shownOwn = useMemo(() => {
    if (group) return group === own ? icons : noOwn
    return query.trim() ? searchOwnIcons(query, icons) : icons.slice(0, firstOwn)
  }, [group, query, icons])
  const shownRecent = useMemo(() => {
    if (group || query.trim() || !recent.length) return []
    return recent.map((emoji) => {
      const found = findEmoji(emoji)
      const base = baseOf(emoji)
      return {
        emoji,
        description: found?.item.description ?? emoji,
        base: base?.tones ? base : undefined,
      }
    })
  }, [group, query, recent])
  const suggested = ai && 'list' in ai && ai.query === query.trim() && !group ? ai.list : none
  const results = useMemo(() => {
    if (group === own) return none
    if (group) return choices.filter((choice) => choice.group === group)
    const found = searchEmoji(query)
    if (!suggested.length) return found
    const shown = new Set(suggested)
    return [...suggested, ...found.filter((choice) => !shown.has(choice))]
  }, [group, query, suggested])
  const count = shownOwn.length + shownRecent.length + results.length
  // An icon of the owner can be deleted meanwhile, also the last one.
  const cursor = Math.min(chosen, Math.max(0, count - 1))
  const busy = painting && !painting.error
  // What the line below the icons would paint. It also shows what became of the last one.
  const description = group ? '' : query.trim() || (painting?.description ?? '')

  // The owner can look for something else before AI is done. The cursor stays there then.
  const stillSearches = (text: string) => searchInput.current?.value.trim() === text

  function openToneMenu(choice: Choice, button: HTMLElement) {
    const options = toneChoices(choice)
    if (!options.length || !listBox.current) return
    const host = listBox.current.getBoundingClientRect()
    const tile = button.getBoundingClientRect()
    const stripWidth = options.length * 34 + 10
    const left = Math.max(
      4,
      Math.min(host.width - stripWidth - 4, tile.left - host.left + tile.width / 2 - stripWidth / 2),
    )
    const above = tile.top - host.top - 44
    const below = above < 4
    const top = below ? tile.bottom - host.top + 4 : above
    const index = Math.max(
      0,
      options.findIndex((opt) => opt.tone === skinTone),
    )
    setToneMenu({ choice, options, top, left, below, cursor: index })
  }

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

  // On a touchscreen nothing hovers: holding opens the icon editor or one-off skin tones.
  const hold = useHold((target) => {
    const ownTarget = target.closest<HTMLElement>('[data-own]')
    if (ownTarget && edit) {
      const one = shownOwn[+ownTarget.dataset.own!]
      if (one) edit(one)
      return
    }
    const tile = target.closest<HTMLElement>('[data-tone-place], [data-tone-recent]')
    if (!tile) return
    const choice =
      tile.dataset.toneRecent !== undefined
        ? shownRecent[+tile.dataset.toneRecent]?.base
        : results[+tile.dataset.tonePlace!]
    if (choice?.tones) openToneMenu(choice, tile)
  })

  function choose(index: number) {
    if (index < shownOwn.length) select(shownOwn[index].entry)
    else if (index < shownOwn.length + shownRecent.length) select(shownRecent[index - shownOwn.length].emoji)
    else select(shownItem(results[index - shownOwn.length - shownRecent.length], skinTone).emoji)
  }

  function filter(value: string, category?: Category) {
    setQuery(value)
    setCategory(category)
    setLimit(batch)
    setCursor(0)
    setToneMenu(null)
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
        {vault && <IconImage asset={one.entry} vault={vault} />}
      </button>
      {edit && (
        <button
          className="own-edit"
          tabIndex={cursor === index ? 0 : -1}
          aria-label={`Edit ${one.name}`}
          title="Edit icon"
          onClick={() => edit(one)}
        >
          <Pencil size={11} />
        </button>
      )}
    </span>
  )

  return (
    <>
      <input
        ref={searchInput}
        autoFocus={!keyboardClosed()}
        aria-label={placeholder.replace(/…$/, '')}
        role="combobox"
        autoComplete="off"
        spellCheck={false}
        maxLength={200}
        aria-expanded={count > 0}
        aria-controls={id}
        aria-activedescendant={count ? `${id}-${cursor}` : undefined}
        placeholder={placeholder}
        value={query}
        onChange={(event) => filter(event.target.value)}
        onKeyDown={(event) => {
          if (forInputMethod(event)) return
          if (toneMenu) {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setToneMenu(null)
              return
            }
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              event.preventDefault()
              const delta = event.key === 'ArrowRight' ? 1 : -1
              setToneMenu({
                ...toneMenu,
                cursor: (toneMenu.cursor + delta + toneMenu.options.length) % toneMenu.options.length,
              })
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              const picked = toneMenu.options[toneMenu.cursor]
              setToneMenu(null)
              if (picked) select(picked.item.emoji)
              return
            }
          }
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
          const next = step(cursor, event.key, [shownOwn.length, shownRecent.length, results.length], columns)
          setCursor(next)
          if (next - shownOwn.length - shownRecent.length >= limit) setLimit(limit + batch)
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
      <div className="emoji-list" ref={listBox}>
        <div
          ref={grid}
          className="emoji-choices"
          id={id}
          role="listbox"
          aria-label="Icons"
          {...hold}
          onScroll={({ currentTarget: el }) => {
            if (toneMenu) setToneMenu(null)
            if (limit < results.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 160)
              setLimit(limit + batch)
          }}
        >
          {(shownOwn.length > 0 || (busy && !group)) && (
            <div className="own-icons" role="group" aria-label="Your icons">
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
          {shownRecent.length > 0 && (
            <>
              <h3>Recent</h3>
              {shownRecent.map((item, place) => {
                const index = shownOwn.length + place
                return (
                  <button
                    key={`recent-${item.emoji}`}
                    id={`${id}-${index}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={!image && icon === item.emoji}
                    aria-label={item.description}
                    title={item.description}
                    data-current={cursor === index || undefined}
                    data-tone-recent={item.base ? place : undefined}
                    onContextMenu={
                      item.base
                        ? (event) => {
                            event.preventDefault()
                            openToneMenu(item.base!, event.currentTarget)
                          }
                        : undefined
                    }
                    onClick={() => select(item.emoji)}
                  >
                    {item.emoji}
                  </button>
                )
              })}
            </>
          )}
          {!group && results.length > 0 && (shownOwn.length > 0 || shownRecent.length > 0 || busy) && (
            <h3>Emoji</h3>
          )}
          {results.slice(0, limit).map((choice, place) => {
            const index = shownOwn.length + shownRecent.length + place
            const item = shownItem(choice, skinTone)
            const hasTones = !!choice.tones && !choice.variant
            return (
              <button
                key={choice.item.emoji}
                id={`${id}-${index}`}
                role="option"
                tabIndex={-1}
                aria-selected={!image && icon === item.emoji}
                aria-label={item.description}
                title={place < suggested.length ? `${item.description} · suggested by AI` : item.description}
                data-current={cursor === index || undefined}
                data-suggested={place < suggested.length || undefined}
                data-tone-place={hasTones ? place : undefined}
                onContextMenu={
                  hasTones
                    ? (event) => {
                        event.preventDefault()
                        openToneMenu(choice, event.currentTarget)
                      }
                    : undefined
                }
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
        {toneMenu && (
          <div
            className="emoji-tones"
            role="listbox"
            aria-label="Skin tone"
            style={{ top: toneMenu.top, left: toneMenu.left }}
            onMouseDown={keepFocus}
          >
            {toneMenu.options.map((opt, index) => (
              <button
                key={opt.tone || 'default'}
                type="button"
                role="option"
                aria-selected={toneMenu.cursor === index}
                aria-label={opt.item.description}
                title={opt.label}
                onClick={() => {
                  setToneMenu(null)
                  select(opt.item.emoji)
                }}
              >
                {opt.item.emoji}
              </button>
            ))}
          </div>
        )}
        {suggest && query.trim() && !group && (
          <button
            className="emoji-ask"
            disabled={ai && 'busy' in ai}
            title={`Ask AI for emoji that fit “${query.trim()}” (${keys('Mod-Enter')})`}
            onClick={() => void askAI()}
          >
            {ai && 'busy' in ai ? <LoaderCircle size={15} className="spinner" /> : <Sparkles size={15} />}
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
            {busy ? <LoaderCircle size={15} className="spinner" /> : <WandSparkles size={15} />}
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
