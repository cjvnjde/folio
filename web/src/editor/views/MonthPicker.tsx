import { useRef, useState, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { Popover } from '@base-ui/react/popover'
import dayjs, { type Dayjs } from 'dayjs'
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { BackCloses } from '../../ui/BackCloses'
import '../parts/toolbar.css'
import { entries, format, pageOfMonths, pageOfYears } from './calendar'
import { stop } from './ViewCard'

const yearOf = (day: Dayjs) => format(day, { year: 'numeric' })

/** The month of a calendar, as its title. It opens the other months and years. */
export function MonthPicker({
  month,
  days,
  onPick,
}: {
  month: Dayjs
  /** The days of all rows, to show which months and years have some. */
  days: string[]
  onPick: (month: Dayjs) => void
}) {
  const [open, setOpen] = useState(false)
  const [year, setYear] = useState(month.year())
  // One of the years to choose from, while those are in place of the months.
  const [around, setAround] = useState<number>()
  const grid = useRef<HTMLDivElement>(null)

  const years = around !== undefined
  const unit = years ? 'year' : 'month'
  const page = years ? pageOfYears(around) : pageOfMonths(year)
  const shown = page.findIndex((one) => one.isSame(month, unit))
  const start = shown < 0 ? 0 : shown

  const focusOn = (index: number) => (grid.current?.children[index] as HTMLElement | undefined)?.focus()
  const turn = (by: number) => (years ? setAround(around + by * page.length) : setYear(year + by))
  function pick(one: Dayjs) {
    if (years) {
      flushSync(() => {
        setYear(one.year())
        setAround(undefined)
      })
      return focusOn(one.isSame(month, 'year') ? month.month() : 0)
    }
    setOpen(false)
    if (!one.isSame(month, 'month')) onPick(one)
  }
  // The arrow keys go on to the page before or after this one.
  function press(event: KeyboardEvent<HTMLElement>) {
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 }[event.key]
    const from = [...event.currentTarget.children].indexOf(event.target as Element)
    if (!steps || from < 0 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    event.preventDefault()
    const next = from + steps
    if (!page[next]) flushSync(() => turn(Math.sign(steps)))
    focusOn((next + page.length) % page.length)
  }
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) return
        setYear(month.year())
        setAround(undefined)
      }}
    >
      <Popover.Trigger className="edit-menu" title="Choose a month">
        {format(month, { month: 'long', year: 'numeric' })}
        <ChevronDown />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="folio-view-layer" align="start" sideOffset={5} collisionPadding={8}>
          <Popover.Popup
            className="menu view-menu view-months"
            aria-label="Choose a month"
            initialFocus={(way) =>
              way === 'touch' || grid.current?.querySelector<HTMLElement>('[tabindex="0"]')
            }
            onClick={stop}
          >
            <header>
              <button
                type="button"
                className="icon"
                aria-label={years ? 'Earlier years' : 'Previous year'}
                title={years ? 'Earlier years' : 'Previous year'}
                onClick={() => turn(-1)}
              >
                <ChevronLeft />
              </button>
              <button
                type="button"
                className="edit-menu"
                aria-expanded={years}
                title={years ? 'Back to the months' : 'Choose a year'}
                onClick={() => setAround(years ? undefined : year)}
              >
                {years ? `${yearOf(page[0])} – ${yearOf(page.at(-1)!)}` : yearOf(page[0])}
                <ChevronDown />
              </button>
              <button
                type="button"
                className="icon"
                aria-label={years ? 'Later years' : 'Next year'}
                title={years ? 'Later years' : 'Next year'}
                onClick={() => turn(1)}
              >
                <ChevronRight />
              </button>
            </header>
            <div ref={grid} key={`${unit} ${page[0].year()}`} onKeyDown={press}>
              {page.map((one, i) => {
                const written = one.format(years ? 'YYYY' : 'YYYY-MM')
                const count = days.filter((day) => day.startsWith(written)).length
                const name = years ? yearOf(one) : format(one, { month: 'long', year: 'numeric' })
                return (
                  <button
                    key={i}
                    type="button"
                    tabIndex={i === start ? 0 : -1}
                    aria-label={`${name}, ${entries(count)}`}
                    aria-current={one.isSame(dayjs(), unit) ? 'date' : undefined}
                    aria-pressed={i === shown}
                    data-filled={count > 0 || undefined}
                    onClick={() => pick(one)}
                  >
                    <span>{years ? name : format(one, { month: 'short' })}</span>
                  </button>
                )
              })}
            </div>
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
