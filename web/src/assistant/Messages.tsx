import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { AnswerEdits, ChatMessage, Passage } from '../api'
import { zoom } from '../editor/media/lightbox'
import { RememberedLines } from '../memory/RememberedLines'
import { TaskCards } from '../tasks/TaskCards'
import { relative } from '../vault/paths'
import { Answer, type Setting } from './Answer'
import { contextFiles, showPassage, type ContextFiles } from './context'
import { Cost } from './Cost'
import { Did, worked } from './Did'
import { ShowEdits } from './Edits'
import { growTo } from './growTo'
import { linkMentions, renderQuestion } from './messageMarkdown'
import { EditMessage, MessageTools, type ChatActions } from './MessageTools'
import { answerId, type Pending } from './pageState'
import { Permission } from './Permission'
import { Plan } from './Plan'
import { Pictures } from './Pictures'
import { Answered, Question } from './Question'
import { planOf, withoutPlan } from './steps'
import { hasThumbnail, Thumbnail } from './Thumbnail'

/** What the owner sent. */
function Sent({
  text,
  passages,
  doc,
  options: { vault, editor, onError },
  index,
}: Setting & { text: string; passages?: Passage[]; index?: ContextFiles }) {
  const linked = useMemo(() => linkMentions(text, passages, index), [text, passages, index])
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const content = renderQuestion(linked, {
      path: doc.path,
      entries: vault.entries,
      passages,
      onPassage(passage) {
        showPassage(editor.current, passage, onError)
      },
    })
    // Most changes of the files change nothing here, and what is selected stays selected.
    const next = document.createDocumentFragment()
    next.append(content ?? text)
    growTo(ref.current!, next)
  }, [text, linked, doc.path, vault.entries, passages, editor, onError])
  const pictures = linked.files.filter(hasThumbnail)
  return (
    <>
      {!!pictures.length && (
        <div className="ai-sent-images">
          {pictures.map((file) => (
            <button
              key={file.id}
              title={file.path}
              aria-label="Show large"
              onClick={(event) => zoom(event.currentTarget.querySelector('img')!)}
            >
              <Thumbnail file={file} vault={vault} />
            </button>
          ))}
        </div>
      )}
      <div className="ai-user-text ai-markdown" dir="auto" ref={ref} />
    </>
  )
}

/** Which lists of what the assistant did are open. */
export interface Folds {
  open: Record<string, boolean>
  toggle: (answer: string, open: boolean) => void
}

/**
 * Messages of a chat or a comment. Only in a chat, "@" and a path name a file. With
 * `actions`, something can be done with them.
 */
export function Messages({
  items,
  edits,
  doc,
  options,
  chat,
  sent,
  latest,
  folds,
  actions,
}: Setting & {
  items: ChatMessage[]
  /** What answers to a comment changed in the note. */
  edits?: AnswerEdits
  chat?: boolean
  /** The one that has no answer yet, so nothing can be done with it. */
  sent?: ChatMessage
  /** The icons under the last answer always show. */
  latest?: boolean
  folds?: Folds
  actions?: ChatActions
}) {
  // Without a mouse, a tap on a message brings its icons.
  const [tapped, tap] = useState<string>()
  const { entries } = options.vault
  const { servers } = options.session.ai
  const index = useMemo(
    () => (chat ? contextFiles(entries, doc.id, servers) : undefined),
    [chat, entries, doc.id, servers],
  )
  // A newer summary also stands for the ones before it.
  const compacted = items.findLast((message) => message.summary)
  return items.map((message, at) => {
    const { id, author, text, passages, summary, activity } = message
    // Only the last answer that wrote a task shows it.
    const tasks = message.tasks?.filter(
      (path) => !items.slice(at + 1).some((later) => later.tasks?.includes(path)),
    )
    const changed = edits?.[id]?.map(({ expected, replacement }) => ({
      before: expected,
      after: replacement,
    }))
    const tools = actions && message !== sent && <MessageTools {...{ message, options, actions }} />
    const active = tapped === id ? 'true' : undefined
    return (
      <Fragment key={id}>
        {author === 'ai' ? (
          <div
            className="ai-message ai-answer"
            data-tapped={active}
            data-latest={latest && at === items.length - 1 ? 'true' : undefined}
            onClick={() => tap(id)}
          >
            {folds && !!(activity?.length || message.cost?.length) && (
              <Did
                items={activity}
                label={worked(items[at - 1]?.at ?? '', message.at, activity)}
                cost={message.cost && <Cost models={message.cost} soFar={message.soFar} />}
                entries={entries}
                open={!!folds.open[id]}
                toggle={(open) => folds.toggle(id, open)}
              />
            )}
            <Answered activity={activity} />
            <Answer {...{ text, doc, options }} sources={message.sources} />
            {chat && <Pictures {...{ activity, options }} />}
            {!!tasks?.length && (
              <TaskCards
                paths={tasks}
                tasks={options.tasks}
                vault={options.vault}
                open={(path) => options.onLink(relative(doc.path, path), false, doc.path)}
              />
            )}
            {!!message.remembered?.length && (
              <RememberedLines lines={message.remembered} onError={options.onError} />
            )}
            {tools ?? (changed && <ShowEdits changes={changed} />)}
          </div>
        ) : actions?.editing?.id === id ? (
          <div className="ai-message ai-user">
            <EditMessage {...{ message, actions }} />
          </div>
        ) : (
          <div className="ai-message ai-user" data-tapped={active} onClick={() => tap(id)}>
            <Sent {...{ text, passages, doc, options, index }} />
            {tools}
          </div>
        )}
        {summary && message === compacted && (
          <details className="ai-changes ai-compacted">
            <summary>
              Chat compacted <ChevronRight size={13} />
            </summary>
            <Answer {...{ text: summary, doc, options }} />
          </details>
        )}
      </Fragment>
    )
  })
}

/** What the assistant is doing, in a word or two. */
export function doing({ question, progress, stream }: Pending) {
  return question && !progress ? 'Waiting for your answer' : progress || (stream ? 'Writing…' : 'Thinking')
}

/** What the assistant is doing for a message that was sent. In a chat, a click shows what it did so far. */
export function Activity({
  pending,
  folds,
  chat,
  answered,
  ...setting
}: Setting & {
  pending: Pending
  folds?: Folds
  chat?: boolean
  /** The owner answered a question. */
  answered?: () => void
}) {
  const { question, stream, activity } = pending
  const waits = !!question && !pending.progress
  const now = doing(pending)
  // The answer has the same ID, so an open list stays open.
  const answer = answerId(pending)
  const did = withoutPlan(activity)
  // The answer ends the last step, so the plan makes room for it.
  const steps = planOf(activity)
  const plan = folds && !!steps && !(stream && steps.every(({ status }) => status !== 'pending')) && (
    <Plan steps={steps} />
  )
  const list = folds && !!did.length && (
    <Did
      items={did}
      label={now}
      entries={setting.options.vault.entries}
      open={!!folds.open[answer]}
      toggle={(open) => folds.toggle(answer, open)}
    />
  )
  const asks = question && ('server' in question || chat)
  return (
    <>
      {list ? (
        <div className={waits ? undefined : 'ai-working'} role="status">
          {list}
        </div>
      ) : (
        !asks &&
        (!stream || folds) && (
          <span className="ai-activity" role="status">
            {now}
          </span>
        )
      )}
      {/* In one place all the time, or it would close and open again. */}
      {plan}
      <Answered activity={activity} />
      {question && 'server' in question ? (
        <Permission key={question.id} question={question} />
      ) : question && chat ? (
        <Question key={question.id} {...{ question, answered }} {...setting} />
      ) : (
        stream && (
          <div className="ai-stream ai-message">
            <Answer growing text={stream} {...setting} />
          </div>
        )
      )}
      {chat && <Pictures {...{ activity }} options={setting.options} arriving />}
    </>
  )
}
