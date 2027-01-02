import { useRef, useState, type KeyboardEvent } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { RotateCcw, Search } from 'lucide-react'
import {
  assign,
  comboFor,
  commands,
  groups,
  holders,
  isChanged,
  keysOf,
  type CommandId,
  type Shortcuts,
} from '../ui/commands'
import { keys } from '../ui/shortcuts'
import { matches, readKeys } from './pressedKeys'
import './shortcut-settings.css'

const list = new Intl.ListFormat('en', { type: 'conjunction' })
const shownKeys = (combos: string[]) => list.format(combos.map((combo) => keys(combo)))

/** What a command gets if other ones give it up. */
interface Offer {
  combos: string[]
  inTheWay?: string[]
  /** What is taken, and by which commands. */
  says: string
}
/** The command that waits for keys, in place of its first ones, second ones and so on. */
interface Asking {
  id: CommandId
  at: number
  problem?: string
  offer?: Offer
}

function usedBy(combos: string[], taken: CommandId[]) {
  const names = list.format(taken.map((id) => commands[id].name))
  return `${shownKeys(combos)} ${combos.length > 1 ? 'are' : 'is'} used by ${names}.`
}

/** All commands with their keys. A click on the keys of one waits for new ones. */
export function ShortcutSettings({
  shortcuts,
  change,
}: {
  shortcuts: Shortcuts
  change: (shortcuts: Shortcuts) => void
}) {
  const [typed, setTyped] = useState('')
  const [asking, setAsking] = useState<Asking>()
  const found = groups
    .map(({ name, ids }) => ({ name, ids: ids.filter((id) => matches(id, typed, shortcuts)) }))
    .filter(({ ids }) => ids.length)

  function reset(id: CommandId) {
    const combos = commands[id].keys
    const taken = holders(id, combos, shortcuts)
    if (!taken.length) {
      change(assign(id, combos, shortcuts))
      return setAsking(undefined)
    }
    const gone = combos.filter((combo) => holders(id, [combo], shortcuts).length)
    setAsking({ id, at: 0, offer: { combos, says: usedBy(gone, taken) } })
  }
  return (
    <div className="shortcut-settings" data-setting-id="shortcuts">
      <label className="field">
        <Search size={15} />
        <input
          aria-label="Search shortcuts"
          placeholder="Search a command or keys…"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          // The keys of a command find it.
          onKeyDown={(event) => {
            const combo = comboFor(event.nativeEvent)
            if (!combo) return
            event.preventDefault()
            setTyped(keys(combo))
          }}
        />
      </label>
      {found.map(({ name, ids }) => (
        <section key={name} className="settings-part" aria-label={name}>
          <div className="shortcut-group">{name}</div>
          <ul>
            {ids.map((id) => (
              <ShortcutRow
                key={id}
                id={id}
                shortcuts={shortcuts}
                asking={asking?.id === id ? asking : undefined}
                ask={setAsking}
                change={change}
                reset={() => reset(id)}
              />
            ))}
          </ul>
        </section>
      ))}
      {!found.length && <small role="status">No matching commands</small>}
    </div>
  )
}

function ShortcutRow({
  id,
  shortcuts,
  asking,
  ask,
  change,
  reset,
}: {
  id: CommandId
  shortcuts: Shortcuts
  asking?: Asking
  ask: (asking: Asking | undefined) => void
  change: (shortcuts: Shortcuts) => void
  reset: () => void
}) {
  const row = useRef<HTMLLIElement>(null)
  const { name, keys: defaults } = commands[id]
  const combos = keysOf(id, shortcuts)
  const offer = asking?.offer
  const focusKeys = (at = 0) => row.current!.querySelectorAll<HTMLElement>('.shortcut-keys')[at].focus()

  function press(event: KeyboardEvent, at: number) {
    // Tab goes on to the next button.
    if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    if (event.key === 'Escape') return ask(undefined)
    const wish = readKeys(event.nativeEvent, id, shortcuts)
    if (!wish) return
    if ('problem' in wish) return ask({ id, at, problem: wish.problem })
    const { combo, inTheWay, taken } = wish
    const next = [...new Set([...combos.slice(0, at), combo, ...combos.slice(at + 1)])]
    if (taken.length) return ask({ id, at, offer: { combos: next, inTheWay, says: usedBy([combo], taken) } })
    change(assign(id, next, shortcuts))
    ask(undefined)
    if (at >= next.length) focusKeys()
  }
  return (
    <li ref={row} data-setting-id={`shortcut-${id}`}>
      <div className="shortcut-row">
        <span>{name}</span>
        {isChanged(id, shortcuts) && (
          <button
            type="button"
            className="icon"
            title={defaults.length ? `Back to ${shownKeys(defaults)}` : 'Clear shortcut'}
            aria-label={`${name}: ${defaults.length ? `back to ${shownKeys(defaults)}` : 'clear shortcut'}`}
            onClick={() => {
              // This button goes away.
              focusKeys()
              reset()
            }}
          >
            <RotateCcw />
          </button>
        )}
        {(combos.length ? combos : ['']).map((combo, at) => {
          const waits = asking?.at === at && !offer
          return (
            <button
              key={at}
              type="button"
              className="shortcut-keys"
              aria-label={`${name}: ${waits ? 'press keys' : combo ? keys(combo) : 'none'}`}
              data-waits={waits || undefined}
              onClick={(event) => {
                // Safari gives no button the focus.
                event.currentTarget.focus()
                ask(waits ? undefined : { id, at })
              }}
              onKeyDown={waits ? (event) => press(event, at) : undefined}
              onBlur={waits ? () => ask(undefined) : undefined}
            >
              {waits ? 'Press keys…' : combo ? keys(combo) : <span className="muted">None</span>}
            </button>
          )
        })}
      </div>
      <Answer
        problem={asking?.problem}
        offer={offer}
        take={({ combos, inTheWay }) => {
          focusKeys()
          change(assign(id, combos, shortcuts, inTheWay))
          ask(undefined)
        }}
        cancel={() => {
          focusKeys(asking?.at)
          ask(undefined)
        }}
      />
    </li>
  )
}

/** Why keys can't be used, or which command would lose them. */
function Answer({
  problem,
  offer,
  take,
  cancel,
}: {
  problem?: string
  offer?: Offer
  take: (offer: Offer) => void
  cancel: () => void
}) {
  // It keeps its words while it closes.
  const last = useRef({ problem, offer })
  if (problem || offer) last.current = { problem, offer }
  const shown = last.current
  return (
    <Collapsible.Root open={!!(problem || offer)}>
      <Collapsible.Panel className="settings-fold">
        <div
          className="shortcut-answer"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            cancel()
          }}
        >
          <span role="alert">{shown.offer?.says ?? shown.problem}</span>
          {shown.offer && (
            <>
              <button type="button" autoFocus onClick={() => offer && take(offer)}>
                Use it here
              </button>
              <button type="button" onClick={cancel}>
                Cancel
              </button>
            </>
          )}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  )
}
