import { Fragment, useEffectEvent, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import type { AnswerEdits, ChatMessage, Document, Passage } from '../api'
import { matches } from '../markdown/passages'
import { TaskCards } from '../tasks/TaskCards'
import { contextFiles, type ContextFiles } from './context'
import { ShowEdits } from './Edits'
import { connectFiles, linkMentions, renderAnswer, renderPartial, renderQuestion } from './messageMarkdown'
import type { Pending } from './pageState'
import { Permission } from './Permission'
import { SavePrompt } from './SavePrompt'
import { ServerCalls } from './ServerCalls'
import { hasThumbnail, Thumbnail } from './Thumbnail'
import type { AssistantProps } from './types'

interface Setting {
  doc: Document
  options: AssistantProps
}

function Answer({ text, doc, options }: Setting & { text: string }) {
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
  return <div className="ai-markdown" ref={ref} dir="auto" />
}

function Question({
  text,
  passages,
  doc,
  options: { vault, editor, onError },
  index,
  children,
}: Setting & { text: string; passages?: Passage[]; index?: ContextFiles; children?: ReactNode }) {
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
            <a
              key={file.id}
              href={`/n/${encodeURIComponent(file.id)}`}
              title={file.path}
              target="_blank"
              rel="noreferrer"
            >
              <Thumbnail file={file} vault={vault} />
            </a>
          ))}
        </div>
      )}
      <div className="ai-said">
        {children}
        <div className="ai-user-text ai-markdown" dir="auto" ref={ref} />
      </div>
    </>
  )
}

/**
 * Messages of a chat or a comment. Only in a chat, "@" and a path name a file. With
 * `onMenu`, which hears of the open menu, the owner's messages can be saved as prompts.
 */
export function Messages({
  items,
  edits,
  doc,
  options,
  chat,
  onMenu,
}: Setting & {
  items: ChatMessage[]
  /** What the answers changed in the note. */
  edits?: AnswerEdits
  chat?: boolean
  onMenu?: (open: boolean) => void
}) {
  const { entries } = options.vault
  const { servers } = options.session.ai
  const index = useMemo(
    () => (chat ? contextFiles(entries, doc.id, servers) : undefined),
    [chat, entries, doc.id, servers],
  )
  // A newer summary also stands for the ones before it.
  const compacted = items.findLast((message) => message.summary)
  return items.map((message, at) => {
    const { id, author, text, passages, summary, calls } = message
    // Only the last answer that wrote a task shows it.
    const tasks = message.tasks?.filter(
      (path) => !items.slice(at + 1).some((later) => later.tasks?.includes(path)),
    )
    const changed = edits?.[id]
    return (
      <Fragment key={id}>
        {author === 'ai' ? (
          <div className="ai-message ai-answer">
            <Answer {...{ text, doc, options }} />
            {!!calls?.length && <ServerCalls calls={calls} />}
            {!!tasks?.length && <TaskCards paths={tasks} tasks={options.tasks} vault={options.vault} />}
            {changed && <ShowEdits edits={changed} align={chat ? 'start' : 'end'} onMenu={onMenu} />}
          </div>
        ) : (
          <div className="ai-message ai-user">
            <Question {...{ text, passages, doc, options, index }}>
              {onMenu && <SavePrompt {...{ message, options, onMenu }} />}
            </Question>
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

/** What the assistant is doing for a message that was sent. */
export function Activity({ pending }: { pending: Pending }) {
  if (pending.question) return <Permission key={pending.question.id} question={pending.question} />
  if (pending.stream) return <StreamingAnswer text={pending.stream} />
  return (
    <span className="ai-activity" role="status">
      {pending.image ? 'Editing image…' : pending.progress || 'Thinking'}
    </span>
  )
}
