import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import type { Activity, Choice, OwnerAnswer, OwnerQuestion } from '../../api'
import { answerView } from '../../editor/media/htmlPreview'
import { zoom } from '../../editor/media/lightbox'
import { scrollReel, type ReelEdges } from '../../editor/media/reel'
import { Answer, type Setting } from './Answer'

/** What the assistant wants to know from the owner. */
export interface AskedOwner extends OwnerQuestion {
  /** What went wrong with the answer before. */
  error?: string
  /** Tells whether the answer got there. */
  answer: (value: OwnerAnswer) => Promise<boolean>
}

/** A small tool of the assistant, in which the owner sets the answer. */
function View({ html, set }: { html: string; set: (text: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const changed = useEffectEvent(set)
  // Only another view may rebuild it, or it would forget what is set.
  useLayoutEffect(() => {
    ref.current!.replaceChildren(answerView(html, (text) => changed(text)))
  }, [html])
  return <div className="ai-question-view" ref={ref} />
}

function Card({
  choice: { label, description, view },
  chosen,
  several,
  disabled,
  choose,
  setting,
}: {
  choice: Choice
  chosen: boolean
  several?: boolean
  disabled: boolean
  choose: () => void
  setting: Setting
}) {
  // The button is for the keyboard, and with a mouse the whole card is one.
  function click({ target }: MouseEvent) {
    if (!(target instanceof Element) || target.closest('button, a, input')) return
    if (target instanceof HTMLImageElement) return zoom(target)
    if (!disabled && getSelection()?.isCollapsed !== false) choose()
  }
  return (
    <li className="ai-choice" data-chosen={chosen || undefined} onClick={click}>
      {view && <Answer text={view} {...setting} />}
      <button disabled={disabled} aria-pressed={several ? chosen : undefined} onClick={choose}>
        <span>
          <strong dir="auto">{label}</strong>
          {description && <small dir="auto">{description}</small>}
        </span>
        {several && <Check size={16} />}
      </button>
    </li>
  )
}

/** Choice cards on one sideways line, with arrows at either side when more wait there. */
function CardReel({ count, children }: { count: number; children: ReactNode }) {
  const strip = useRef<HTMLUListElement>(null)
  const control = useRef<ReturnType<typeof scrollReel>>(undefined)
  const [edges, setEdges] = useState<ReelEdges>({ before: false, after: false })
  useLayoutEffect(() => {
    const reel = scrollReel(strip.current!, (next) =>
      setEdges((was) => (was.before === next.before && was.after === next.after ? was : next)),
    )
    control.current = reel
    return () => {
      reel.stop()
      control.current = undefined
    }
  }, [count])
  const arrow = (forward: boolean) => {
    const label = forward ? 'Next choice' : 'Previous choice'
    return (
      <button
        type="button"
        className={`fr-arrow ${forward ? 'fr-next' : 'fr-previous'}`}
        aria-label={label}
        title={label}
        hidden={forward ? !edges.after : !edges.before}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => control.current?.step(forward)}
      >
        {forward ? (
          <ChevronRight size={17} strokeWidth={1.75} />
        ) : (
          <ChevronLeft size={17} strokeWidth={1.75} />
        )}
      </button>
    )
  }
  return (
    <div className="ai-cards-reel">
      <ul className="ai-cards" ref={strip}>
        {children}
      </ul>
      {arrow(false)}
      {arrow(true)}
    </div>
  )
}

/** A question of the assistant, with what the owner can choose or set. Their own words go into the prompt. */
export function Question({
  question,
  answered,
  ...setting
}: Setting & { question: AskedOwner; answered?: () => void }) {
  const { question: text, choices = [], several, view, error, answer } = question
  const [chosen, setChosen] = useState<string[]>([])
  const [set, setSet] = useState('')
  const [sending, setSending] = useState(false)
  const id = useId()
  async function send(value: OwnerAnswer) {
    setSending(true)
    answered?.()
    await answer(value)
    setSending(false)
  }
  function choose(label: string) {
    if (!several) return void send({ chosen: [label] })
    const next = chosen.includes(label) ? chosen.filter((other) => other !== label) : [...chosen, label]
    setChosen(choices.map((choice) => choice.label).filter((other) => next.includes(other)))
  }
  const cards = choices.some((choice) => choice.view)
  const items = choices.map((choice) => (
    <Card
      key={choice.label}
      {...{ choice, several, setting }}
      chosen={chosen.includes(choice.label)}
      disabled={sending}
      choose={() => choose(choice.label)}
    />
  ))
  return (
    // The focus stays where it is: a key that is meant for the prompt must not answer anything.
    <div className="ai-question" role="group" aria-labelledby={id}>
      <p id={id} role="status" dir="auto">
        {text}
      </p>
      {view ? (
        <View html={view} set={setSet} />
      ) : cards ? (
        <CardReel count={choices.length}>{items}</CardReel>
      ) : (
        <ul>{items}</ul>
      )}
      {error && (
        <div className="ai-warning" role="alert">
          {error}
        </div>
      )}
      <div className="ai-question-actions">
        <button className="ai-decide" disabled={sending} onClick={() => void send({ decide: true })}>
          You decide
        </button>
        {view && <span dir="auto">{set}</span>}
        {(view || several) && (
          <button
            className="primary"
            disabled={sending || !(view ? set : chosen.length)}
            onClick={() => void send(view ? { set } : { chosen })}
          >
            {view ? 'Use this' : 'Continue'}
          </button>
        )}
      </div>
    </div>
  )
}

/** The questions that the owner answered on the way to an answer. */
export function Answered({ activity = [] }: { activity?: Activity[] }) {
  const questions = activity.filter(({ kind }) => kind === 'question')
  if (!questions.length) return null
  return (
    <ul className="ai-answered" aria-label="What you answered">
      {questions.map(({ query, note }, index) => (
        <li key={index} dir="auto">
          {query} <strong>{note}</strong>
        </li>
      ))}
    </ul>
  )
}
