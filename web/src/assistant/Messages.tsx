import { Fragment, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { AnswerEdits, ChatMessage, Passage, Source } from '../api'
import { zoom } from '../editor/media/lightbox'
import { matches } from '../markdown/passages'
import { RememberedLines } from '../memory/RememberedLines'
import { TaskCards } from '../tasks/TaskCards'
import { contextFiles, type ContextFiles } from './context'
import { Cost } from './Cost'
import { Did, worked } from './Did'
import { ShowEdits } from './Edits'
import { connectFiles, linkMentions, renderAnswer, renderPartial, renderQuestion } from './messageMarkdown'
import { EditMessage, MessageTools, type ChatActions } from './MessageTools'
import type { Pending } from './pageState'
import { Permission } from './Permission'
import { Plan } from './Plan'
import { Pictures } from './Pictures'
import { useSourceCard } from './SourceCard'
import { connectSources } from './sources'
import { planOf, withoutPlan } from './steps'
import { hasThumbnail, Thumbnail } from './Thumbnail'
import type { AssistantProps, Subject } from './types'

interface Setting {
  doc: Subject
  options: AssistantProps
}

function Answer({ text, sources, doc, options }: Setting & { text: string; sources?: Source[] }) {
  const ref = useRef<HTMLDivElement>(null)
  const { entries, assetURL } = options.vault
  // The handlers can be new with every render. Only new text may rebuild the
  // answer, or its embedded pages would start again.
  const tag = useEffectEvent((name: string) => options.onTag(name))
  const fail = useEffectEvent((message: string) => options.onError(message))
  useLayoutEffect(() => {
    ref.current!.replaceChildren(renderAnswer(text, { onTag: (name) => tag(name), onError: (e) => fail(e) }))
  }, [text])
  useLayoutEffect(
    () => connectFiles(ref.current!, doc.path, entries, assetURL),
    [text, doc.path, entries, assetURL],
  )
  useLayoutEffect(() => connectSources(ref.current!, sources), [text, sources])
  const { card, events } = useSourceCard(ref, sources)
  return (
    <>
      <div className="ai-markdown" ref={ref} dir="auto" {...events} />
      {card}
    </>
  )
}

function Question({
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
        const current = editor.current
        if (!current || !matches(current.getText(), passage))
          return onError('This passage has changed since the message was sent.')
        current.jump(passage.from, passage.to)
      },
    })
    ref.current!.replaceChildren(content ?? text)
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
  latest,
  folds,
  actions,
}: Setting & {
  items: ChatMessage[]
  /** What the answers changed in the note. */
  edits?: AnswerEdits
  chat?: boolean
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
    const changed = edits?.[id]
    const tools = actions && <MessageTools {...{ message, options, actions }} />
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
            {folds && !!(activity?.length || changed?.length || message.cost?.length) && (
              <Did
                items={activity}
                label={worked(items[at - 1]?.at ?? '', message.at)}
                changes={changed && { path: doc.path, edits: changed }}
                cost={message.cost && <Cost models={message.cost} soFar={message.soFar} />}
                entries={entries}
                open={!!folds.open[id]}
                toggle={(open) => folds.toggle(id, open)}
              />
            )}
            <Answer {...{ text, doc, options }} sources={message.sources} />
            {chat && <Pictures {...{ activity, options }} />}
            {!!tasks?.length && <TaskCards paths={tasks} tasks={options.tasks} vault={options.vault} />}
            {!!message.remembered?.length && (
              <RememberedLines lines={message.remembered} onError={options.onError} />
            )}
            {tools ?? (changed && !folds && <ShowEdits edits={changed} />)}
          </div>
        ) : actions?.editing?.id === id ? (
          <div className="ai-message ai-user">
            <EditMessage {...{ message, actions }} />
          </div>
        ) : (
          <div className="ai-message ai-user" data-tapped={active} onClick={() => tap(id)}>
            <Question {...{ text, passages, doc, options, index }} />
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

function StreamingAnswer({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    ref.current!.replaceChildren(renderPartial(text))
  }, [text])
  return <div className="ai-stream ai-message ai-markdown" ref={ref} dir="auto" />
}

/** What the assistant is doing for a message that was sent. In a chat, a click shows what it did so far. */
export function Activity({
  pending,
  folds,
  options,
}: {
  pending: Pending
  folds?: Folds
  /** Comes with a chat. */
  options?: AssistantProps
}) {
  const { question, stream, activity } = pending
  const doing = pending.progress || (stream ? 'Writing…' : 'Thinking')
  // The answer has the same ID, so an open list stays open.
  const answer = pending.user.id.replace(/user$/, 'ai')
  const did = withoutPlan(activity)
  // The answer ends the last step, so the plan makes room for it.
  const steps = planOf(activity)
  const plan = folds && !!steps && !(stream && steps.every(({ status }) => status !== 'pending')) && (
    <Plan steps={steps} />
  )
  const list = folds && !!did.length && (
    <Did
      items={did}
      label={doing}
      entries={options?.vault.entries ?? []}
      open={!!folds.open[answer]}
      toggle={(open) => folds.toggle(answer, open)}
    />
  )
  return (
    <>
      {list && (
        <div className="ai-working" role="status">
          {list}
        </div>
      )}
      {list && plan}
      {question ? (
        <Permission key={question.id} question={question} />
      ) : stream ? (
        <StreamingAnswer text={stream} />
      ) : (
        !list && (
          <span className="ai-activity" role="status">
            {doing}
          </span>
        )
      )}
      {!list && plan}
      {options && <Pictures {...{ activity, options }} arriving />}
    </>
  )
}
