import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { Activity, Choice, FieldAnswer, OwnerAnswer, OwnerQuestion, QuestionField } from '../../api'
import { answerView } from '../../editor/media/htmlPreview'
import { zoom } from '../../editor/media/lightbox'
import { scrollReel, type ReelEdges } from '../../editor/media/reel'
import { forInputMethod } from '../../ui/inputMethod'
import { Answer, type Setting } from './Answer'

/** What the assistant wants to know from the owner. */
export interface AskedOwner extends OwnerQuestion {
  /** What went wrong with the answer before. */
  error?: string
  /** Tells whether the answer got there. */
  answer: (value: OwnerAnswer) => Promise<boolean>
}

interface FieldDraft {
  chosen: string[]
  otherOn: boolean
  value: string
}

const OTHER = '__other__'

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

function PreviewCard({
  choice: { label, description, view },
  name,
  chosen,
  several,
  disabled,
  toggle,
  setting,
}: {
  choice: Choice
  name: string
  chosen: boolean
  several: boolean
  disabled: boolean
  toggle: () => void
  setting: Setting
}) {
  // With a mouse the whole card chooses, while links open and pictures zoom.
  function click({ target }: MouseEvent) {
    if (!(target instanceof Element) || target.closest('button, a, input, label')) return
    if (target instanceof HTMLImageElement) return zoom(target)
    if (!disabled && getSelection()?.isCollapsed !== false) toggle()
  }
  return (
    <li className="ai-choice" data-chosen={chosen || undefined} onClick={click}>
      {view && <Answer text={view} {...setting} />}
      <label className="ai-choice-foot">
        <input
          type={several ? 'checkbox' : 'radio'}
          className={several ? undefined : 'ai-q-radio'}
          name={several ? undefined : name}
          checked={chosen}
          disabled={disabled}
          onChange={toggle}
        />
        <span>
          <strong dir="auto">{label}</strong>
          {description && <small dir="auto">{description}</small>}
        </span>
      </label>
    </li>
  )
}

function initialDrafts(fields: QuestionField[]): Record<string, FieldDraft> {
  const drafts: Record<string, FieldDraft> = {}
  for (const field of fields) {
    drafts[field.id] = {
      chosen: [],
      otherOn: false,
      value: field.kind === 'text' || field.kind === 'textarea' ? (field.value ?? '') : '',
    }
  }
  return drafts
}

function isFieldFilled(field: QuestionField, draft: FieldDraft | undefined): boolean {
  if (!draft) return false
  if (field.kind === 'text' || field.kind === 'textarea') return draft.value.trim().length > 0
  if (field.kind === 'radio') return draft.otherOn ? draft.value.trim().length > 0 : draft.chosen.length === 1
  return draft.chosen.length > 0 || (draft.otherOn && draft.value.trim().length > 0)
}

function FieldControl({
  field,
  groupName,
  showHeading,
  draft,
  disabled,
  setting,
  onChange,
  onSubmitKey,
}: {
  field: QuestionField
  groupName: string
  showHeading: boolean
  draft: FieldDraft
  disabled: boolean
  setting: Setting
  onChange: (next: FieldDraft) => void
  onSubmitKey: () => void
}) {
  const otherInput = useRef<HTMLInputElement>(null)
  const choices = field.choices ?? []
  const isCheckbox = field.kind === 'checkbox'
  const isRadio = field.kind === 'radio'
  const hasCards = (isCheckbox || isRadio) && choices.some((choice) => choice.view)
  const hints = [isCheckbox && 'Pick any', field.optional && 'Optional'].filter(Boolean).join(' · ')

  function selectChoice(label: string) {
    if (disabled) return
    if (isRadio) {
      if (label === OTHER) {
        onChange({ chosen: [], otherOn: true, value: draft.value })
        queueMicrotask(() => otherInput.current?.focus())
      } else {
        onChange({ chosen: [label], otherOn: false, value: draft.value })
      }
      return
    }
    if (label === OTHER) {
      const next = !draft.otherOn
      onChange({ ...draft, otherOn: next })
      if (next) queueMicrotask(() => otherInput.current?.focus())
      return
    }
    const next = draft.chosen.includes(label)
      ? draft.chosen.filter((other) => other !== label)
      : [...draft.chosen, label]
    // Preserve the order in which choices are shown.
    const ordered = choices.map((c) => c.label).filter((item) => next.includes(item))
    onChange({ ...draft, chosen: ordered })
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) {
    if (event.key !== 'Enter') return
    if (field.kind === 'textarea' && !(event.metaKey || event.ctrlKey)) return
    if (forInputMethod(event)) return
    event.preventDefault()
    onSubmitKey()
  }

  return (
    <div className="ai-q-group">
      {showHeading && (
        <div className="ai-q-group-title">
          <span dir="auto">{field.label}</span>
          {hints && <span className="ai-q-group-hint">{hints}</span>}
        </div>
      )}
      {hasCards && (
        <CardReel count={choices.length}>
          {choices.map((choice) => (
            <PreviewCard
              key={choice.label}
              choice={choice}
              name={groupName}
              chosen={draft.chosen.includes(choice.label)}
              several={isCheckbox}
              disabled={disabled}
              toggle={() => selectChoice(choice.label)}
              setting={setting}
            />
          ))}
        </CardReel>
      )}
      {(isRadio || isCheckbox) && !hasCards && (
        <div className="ai-q-rows" role={isRadio ? 'radiogroup' : 'group'} aria-label={field.label}>
          {choices.map((choice) => {
            const chosen = draft.chosen.includes(choice.label)
            return (
              <label key={choice.label} className="ai-q-row" data-chosen={chosen || undefined}>
                <input
                  type={isCheckbox ? 'checkbox' : 'radio'}
                  className={isCheckbox ? undefined : 'ai-q-radio'}
                  name={isCheckbox ? undefined : groupName}
                  checked={chosen}
                  disabled={disabled}
                  onChange={() => selectChoice(choice.label)}
                />
                <span className="ai-q-row-text">
                  <strong dir="auto">{choice.label}</strong>
                  {choice.description && <small dir="auto">{choice.description}</small>}
                </span>
              </label>
            )
          })}
        </div>
      )}
      {(isRadio || isCheckbox) && field.other && (
        <div className="ai-q-other-wrap">
          <label className="ai-q-row" data-chosen={draft.otherOn || undefined}>
            <input
              type={isCheckbox ? 'checkbox' : 'radio'}
              className={isCheckbox ? undefined : 'ai-q-radio'}
              name={isCheckbox ? undefined : groupName}
              checked={draft.otherOn}
              disabled={disabled}
              onChange={() => selectChoice(OTHER)}
            />
            <span className="ai-q-row-text">
              <strong>Other…</strong>
            </span>
          </label>
          {draft.otherOn && (
            <div className="ai-q-other-input">
              <input
                ref={otherInput}
                type="text"
                dir="auto"
                aria-label={`${field.label}: Other`}
                placeholder={field.placeholder || 'Type your own answer…'}
                value={draft.value}
                disabled={disabled}
                onChange={(event) => onChange({ ...draft, value: event.target.value })}
                onKeyDown={handleKeyDown}
              />
            </div>
          )}
        </div>
      )}
      {field.kind === 'text' && (
        <div className="ai-q-field-box">
          <input
            type="text"
            dir="auto"
            aria-label={field.label}
            placeholder={field.placeholder || ''}
            value={draft.value}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, value: event.target.value })}
            onKeyDown={handleKeyDown}
          />
        </div>
      )}
      {field.kind === 'textarea' && (
        <div className="ai-q-field-box">
          <textarea
            dir="auto"
            aria-label={field.label}
            placeholder={field.placeholder || ''}
            value={draft.value}
            disabled={disabled}
            onChange={(event) => onChange({ ...draft, value: event.target.value })}
            onKeyDown={handleKeyDown}
          />
        </div>
      )}
    </div>
  )
}

function QuestionBody({
  question,
  answered,
  setting,
}: {
  question: AskedOwner
  answered?: () => void
  setting: Setting
}) {
  const { question: text, choices = [], several, other, fields: rawFields, view, error, answer } = question
  const structured = !!rawFields?.length
  const fields: QuestionField[] = structured
    ? rawFields
    : choices.length
      ? [
          {
            id: '_choices',
            label: text,
            kind: several ? 'checkbox' : 'radio',
            choices,
            other,
          },
        ]
      : []

  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>(() => initialDrafts(fields))
  const [set, setSet] = useState('')
  const [sending, setSending] = useState(false)
  const id = useId()

  async function send(value: OwnerAnswer) {
    setSending(true)
    answered?.()
    await answer(value)
    setSending(false)
  }

  const requiredFields = fields.filter((field) => !field.optional)
  const ready = view
    ? !!set
    : requiredFields.length > 0
      ? requiredFields.every((field) => isFieldFilled(field, drafts[field.id]))
      : fields.some((field) => isFieldFilled(field, drafts[field.id]))

  function submit() {
    if (sending || !ready) return
    if (view) {
      void send({ set })
      return
    }
    if (!structured) {
      const draft = drafts._choices
      const typed = draft.otherOn ? draft.value.trim() : ''
      if (draft.chosen.length && typed) void send({ chosen: draft.chosen, words: typed })
      else if (typed) void send({ words: typed })
      else void send({ chosen: draft.chosen })
      return
    }
    const out: Record<string, FieldAnswer> = {}
    for (const field of fields) {
      const draft = drafts[field.id]
      if (!draft) continue
      if (field.kind === 'text' || field.kind === 'textarea') {
        const value = draft.value.trim()
        if (value) out[field.id] = { value }
      } else if (field.kind === 'radio') {
        if (draft.otherOn) {
          const value = draft.value.trim()
          if (value) out[field.id] = { value }
        } else if (draft.chosen.length) {
          out[field.id] = { chosen: draft.chosen }
        }
      } else {
        const typed = draft.otherOn ? draft.value.trim() : ''
        if (draft.chosen.length || typed) {
          out[field.id] = {
            ...(draft.chosen.length ? { chosen: draft.chosen } : {}),
            ...(typed ? { value: typed } : {}),
          }
        }
      }
    }
    void send({ fields: out })
  }

  const answeredCount = fields.filter((field) => isFieldFilled(field, drafts[field.id])).length

  return (
    // The focus stays where it is: a key that is meant for the prompt must not answer anything.
    <div className="ai-question" role="group" aria-labelledby={id}>
      <div className="ai-question-head">
        <p id={id} role="status" dir="auto">
          {text}
        </p>
      </div>
      <div className="ai-question-body">
        {view ? (
          <View html={view} set={setSet} />
        ) : (
          fields.map((field) => (
            <FieldControl
              key={field.id}
              field={field}
              groupName={`${id}-${field.id}`}
              showHeading={structured}
              draft={drafts[field.id] ?? { chosen: [], otherOn: false, value: '' }}
              disabled={sending}
              setting={setting}
              onChange={(next) => setDrafts((prev) => ({ ...prev, [field.id]: next }))}
              onSubmitKey={submit}
            />
          ))
        )}
      </div>
      {error && (
        <div className="ai-warning ai-question-error" role="alert">
          {error}
        </div>
      )}
      <div className="ai-question-actions">
        <button className="ai-decide" disabled={sending} onClick={() => void send({ decide: true })}>
          You decide
        </button>
        {view && set && (
          <span className="ai-q-summary" dir="auto">
            {set}
          </span>
        )}
        {!view && fields.length > 1 && (
          <span className="ai-q-count">
            {answeredCount}/{fields.length} answered
          </span>
        )}
        <button className="primary" disabled={sending || !ready} onClick={submit}>
          {view ? 'Use this' : 'Continue'}
        </button>
      </div>
    </div>
  )
}

/** A question of the assistant, with what the owner can choose or set. Their own words go into the prompt. */
export function Question({
  question,
  answered,
  ...setting
}: Setting & { question: AskedOwner; answered?: () => void }) {
  return <QuestionBody key={question.id} question={question} answered={answered} setting={setting} />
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
