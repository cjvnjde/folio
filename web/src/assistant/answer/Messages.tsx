import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { AnswerEdits, ChatMessage, Passage } from '../../api'
import { zoom } from '../../editor/media/lightbox'
import { RememberedLines } from '../../memory/RememberedLines'
import { TaskCards } from '../../tasks/TaskCards'
import { relative } from '../../vault/paths'
import { Answer, type Setting } from './Answer'
import { Attached } from '../message/Attached'
import { contextFiles } from '../message/context'
import { Cost } from './Cost'
import { Did, worked } from './Did'
import { ShowEdits } from './Edits'
import { growTo } from './growTo'
import { linkMentions, renderQuestion } from '../message/messageMarkdown'
import { EditMessage, MessageTools, type ChatActions } from './MessageTools'
import { sourcePath } from '../state/ownChat'
import { answerId, type Pending } from '../state/pageState'
import { Permission } from './Permission'
import { Plan } from './Plan'
import { Pictures } from './Pictures'
import { Answered, Question } from './Question'
import { doing, openPlan, waits, withoutPlan } from '../state/steps'
import { hasThumbnail } from '../message/Thumbnail'

/** The files and MCP servers that these texts can name, if there is a name in one of them. */
function useNamed(texts: (string | undefined)[], { options }: Pick<Setting, 'options'>) {
  const { entries } = options.vault
  const { servers } = options.session.ai
  const naming = texts.some((text) => text?.includes('@'))
  return useMemo(() => (naming ? contextFiles(entries, '', servers) : undefined), [naming, entries, servers])
}

/** What the owner sent, with the note that it was about. */
function Sent({
  text,
  passages,
  page,
  doc,
  options: { vault },
  named,
}: Setting & { text: string; passages?: Passage[]; page?: string }) {
  const linked = useMemo(() => linkMentions(text, passages, named), [text, passages, named])
  const ref = useRef<HTMLDivElement>(null)
  const path = (page && vault.entries.find(({ id }) => id === page)?.path) || sourcePath(doc)
  useLayoutEffect(() => {
    const content = renderQuestion(linked, {
      path,
      entries: vault.entries,
      passages,
    })
    // Most changes of the files change nothing here, and what is selected stays selected.
    const next = document.createDocumentFragment()
    next.append(content ?? text)
    growTo(ref.current!, next)
  }, [text, linked, path, vault.entries, passages])
  const pictures = linked.files.filter(hasThumbnail)
  return (
    <>
      {!!(passages?.length || pictures.length) && (
        <Attached parts={passages} files={pictures} vault={vault} enlarge={zoom} />
      )}
      <div className="ai-user-text ai-markdown" dir="auto" ref={ref} />
    </>
  )
}

/** Which lists of what the assistant did are open. */
interface Folds {
  open: Record<string, boolean>
  toggle: (answer: string, open: boolean) => void
}

/** Messages of a chat or a comment. With `actions`, something can be done with them. */
export function Messages({
  items,
  since = '',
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
  /** When the message before these was sent. */
  since?: string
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
  const named = useNamed(
    items.flatMap(({ text, summary }) => [text, summary]),
    { options },
  )
  // A newer summary also stands for the ones before it.
  const compacted = items.findLast((message) => message.summary)
  const pointed = items.map(({ passages = [] }) => passages)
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
                // What changed in this note is below the answer.
                items={
                  changed
                    ? activity?.map((one) => (one.path === doc.path ? { ...one, changes: undefined } : one))
                    : activity
                }
                label={worked(items[at - 1]?.at ?? since, message.at, activity)}
                cost={message.cost && <Cost models={message.cost} soFar={message.soFar} />}
                entries={entries}
                open={!!folds.open[id]}
                toggle={(open) => folds.toggle(id, open)}
              />
            )}
            <Answered activity={activity} />
            <Answer
              {...{ text, doc, options, named }}
              sources={message.sources}
              parts={pointed.slice(0, at).flat()}
            />
            {chat && <Pictures {...{ activity, options }} />}
            {!!tasks?.length && (
              <TaskCards
                paths={tasks}
                tasks={options.tasks}
                vault={options.vault}
                open={(path) => {
                  const from = sourcePath(doc)
                  options.onLink(relative(from, path), false, from)
                }}
              />
            )}
            {!!message.remembered?.length && (
              <RememberedLines lines={message.remembered} onError={options.onError} />
            )}
            {tools ?? (changed && <ShowEdits changes={changed} />)}
          </div>
        ) : actions?.editing?.id === id ? (
          <div className="ai-message ai-user">
            {!!passages?.length && (
              <Attached parts={passages} files={[]} vault={options.vault} enlarge={zoom} />
            )}
            <EditMessage {...{ message, actions }} />
          </div>
        ) : (
          <div className="ai-message ai-user" data-tapped={active} onClick={() => tap(id)}>
            <Sent {...{ text, passages, doc, options, named }} page={message.pageId} />
            {tools}
          </div>
        )}
        {summary && message === compacted && (
          <details className="ai-changes ai-compacted">
            <summary>
              Chat compacted <ChevronRight size={13} />
            </summary>
            <Answer {...{ text: summary, doc, options, named }} />
          </details>
        )}
      </Fragment>
    )
  })
}

/** What the assistant is doing for a message that was sent. With `folds`, a click shows what it did so far. */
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
  const named = useNamed([stream], setting)
  const now = doing(pending)
  // The answer has the same ID, so an open list stays open.
  const answer = answerId(pending)
  const did = withoutPlan(activity)
  const steps = folds && openPlan(pending)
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
        <div className={waits(pending) ? undefined : 'ai-working'} role="status">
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
      {steps && <Plan steps={steps} />}
      <Answered activity={activity} />
      {question && 'server' in question ? (
        <Permission key={question.id} question={question} />
      ) : question && chat ? (
        <Question key={question.id} {...{ question, answered }} {...setting} />
      ) : (
        stream && (
          <div className="ai-stream ai-message">
            <Answer growing text={stream} {...setting} named={named} />
          </div>
        )
      )}
      {chat && <Pictures {...{ activity }} options={setting.options} arriving />}
    </>
  )
}
