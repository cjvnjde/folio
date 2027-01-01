import type { ChatMessage, Document, Entry, RunEvent, Thread } from '../../api'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { contextFiles, sharedBy } from '../message/context'
import type { Waiting } from '../message/drafts'
import { unavailable } from '../state/models'
import { chatOf } from '../state/ownChat'
import { answerId, isHidden, shownChat, treeOf, type Pending } from '../state/pageState'
import { abortable } from './abortable'
import { ask, prepare, type Request, type Unread } from './ask'
import type { Book } from './book'
import { end, message, reporter } from './pending'
import { record } from './record'
import { RunError } from './run'
import { takeChanges, tellOutcome } from './takeChanges'

/** A message in the page's chat. */
export interface Prompt extends Waiting {
  /** The message that this one takes the place of. */
  was?: ChatMessage
  /** The messages that waited and that it is made of, itself first. */
  joined?: string[]
}

export interface Comment {
  thread: Thread
  /** The picture that it is about. */
  image?: Entry
  /** Save it without asking the assistant. */
  commentOnly?: boolean
}

// What a message without a note has in place of one.
const noNote = (id: string): Document => ({
  id,
  path: '',
  kind: 'note',
  revision: 0,
  size: 0,
  hash: '',
  text: '',
  threads: [],
})

// Does in the app what the answer asks for, such as opening a note. Only where the owner sees it.
function actInApp(book: Book, request: Request, { ui }: RunEvent, folder: boolean) {
  const { key, thread, conversationId: id, current } = request
  const isHere = thread
    ? !!current()
    : book.isMounted &&
      book.chat === key &&
      book.get(key).conversationId === id &&
      !isHidden(book.get(key), `${request.id}-ai`)
  if (!ui?.length || !isHere) return
  const fromChat = id
    ? { id, documentId: chatOf(key) ? undefined : key, folder: folder || undefined }
    : undefined
  void Promise.resolve(book.props.onUIAction?.(ui, fromChat)).catch((error) =>
    book.props.onError(errorMessage(error)),
  )
}

/**
 * Sends a message of the page's chat, or the unsent comment on a thread. Saves the
 * comment, asks the assistant, makes the changes it proposes and keeps its answer.
 * The page's state shows how far it is and what went wrong. Tells whether the
 * next message can follow.
 */
export async function submit(book: Book, id: string, what: Prompt | Comment): Promise<boolean> {
  const page = book.get(id)
  const { editor, vault, session } = book.props
  const comment = 'thread' in what ? what : undefined
  const prompt = 'thread' in what ? undefined : what
  const thread = comment?.thread
  const own = !!chatOf(id)
  const folder = !own && vault.entries.find((entry) => entry.id === id)?.kind === 'folder'
  const about = prompt?.page ?? (own || folder ? undefined : id)
  // The next message can also go out while another note is open.
  const open = !about ? noNote(id) : editor.current && vault.doc?.id === about ? vault.doc : undefined
  const chat = prompt?.conversationId
  const { last } = shownChat(page, chat)
  // The assistant gets the chat as it shows, or another version of it.
  const after = prompt && (prompt.after ?? last ?? '')
  // Something else can be on its way in every other comment, chat and version of a chat.
  const isTaken = page.running.some((pending) =>
    thread ? pending.threadId === thread.id : pending.conversationId === chat && answerId(pending) === after,
  )
  if (isTaken || (thread && !open)) return false
  const question = prompt?.text ?? page.drafts.inputs[thread!.id]?.text
  const ai = !comment?.commentOnly && !unavailable(book.props)
  if (!question?.trim() || (prompt && !ai)) return false

  const controller = new AbortController()
  const { signal } = controller
  const text = !about ? '' : open && editor.current!.getText()
  const requestId = prompt?.id ?? crypto.randomUUID()
  const user = message(requestId, 'user', question)
  // By the clock of this device, it could come before the one that it follows.
  const newest = treeOf(page, chat).newest
  if (chat && Date.parse(user.at) <= newest) user.at = new Date(newest + 1).toISOString()
  // While no other answer can come in between, the server knows what is last.
  const messages = page.conversations.find(({ id }) => id === chat)?.messages
  const isLast =
    after === (messages?.at(-1)?.id ?? '') &&
    !page.running.some(({ conversationId }) => conversationId === chat)
  const pending: Pending = {
    ai,
    threadId: thread?.id,
    conversationId: prompt?.conversationId,
    user: {
      ...user,
      passages: prompt?.passages?.length ? prompt.passages : undefined,
      after,
      pageId: prompt?.page,
    },
    controller,
    after,
    was: prompt?.was?.id,
    joined: prompt?.joined,
    page: prompt?.page,
    open: prompt?.open?.id,
  }
  const discussion = prompt?.conversationId ?? thread!.id
  const sent: Unread = {
    id: requestId,
    key: id,
    about,
    model: prompt,
    question,
    passages: pending.user.passages,
    open: prompt?.open,
    thread,
    image: comment?.image,
    conversationId: prompt?.conversationId,
    discussion,
    joined: prompt?.joined,
    after: isLast ? undefined : after,
    signal,
    // The answer to a comment changes its note only while that is open.
    current: book.visiting(about, prompt && id),
    ...(ai && sharedBy(question, contextFiles(vault.entries, about ?? '', session.ai.servers))),
  }
  const progress = reporter(book, id, pending)
  // A copy, or the book would not see what changes in it later.
  book.begin(
    id,
    { ...pending },
    {
      conversationId: page.conversationId ?? prompt?.conversationId,
      editing: page.editing?.id === prompt?.was?.id ? undefined : page.editing,
    },
  )
  book.setError(id, discussion, '')
  book.settled(id, discussion, after)
  book.setMissed(id, discussion)
  // The answer is there, whatever becomes of its changes.
  let answered = false
  // The run ended while this page was cut off. The server has saved what came of it.
  let behind = false
  let failed = false
  let fine = false
  try {
    const request = prepare(sent, open ?? (await abortable(vault.read(about!), signal)), text)
    if (request.passages) pending.user = { ...pending.user, passages: request.passages }
    if (thread) {
      const { user } = pending
      await vault.thread({ ...thread, messages: [...thread.messages, user], updatedAt: user.at })
      book.discard(id, thread.id)
    }
    if (!ai) return (fine = true)
    const result = await ask(book, request, progress)
    signal.throwIfAborted()
    answered = true
    book.unqueue(id, ...(pending.joined ?? []))
    if (!result) {
      behind = true
      return (fine = !book.get(id).errors[discussion])
    }

    const taken = await takeChanges(book, request, result, progress)
    let kept = false
    try {
      await record(book, request, pending.user, result, taken)
      kept = true
    } finally {
      await tellOutcome(book, request, taken, kept)
    }
    const { by, applied } = taken
    // Otherwise the owner looks at it first, before the next message goes out.
    fine = !signal.aborted && !applied?.error && !applied?.missed
    if (fine && by !== 'server') actInApp(book, request, result, folder)
    return fine
  } catch (error) {
    failed = true
    if (error instanceof RunError) {
      const { text, at, passages } = pending.user
      book.failed(id, {
        id: requestId,
        threadId: thread?.id,
        conversationId: prompt?.conversationId,
        pageId: prompt?.page,
        prompt: text,
        passages,
        at,
        after: after?.replace(/-ai$/, ''),
        error: error.message,
      })
    } else if (error !== left && (!signal.aborted || book.props.preferences.enabled))
      book.setError(
        id,
        discussion,
        signal.aborted && error === signal.reason ? 'Stopped.' : errorMessage(error),
        answered ? `${requestId}-ai` : after,
      )
    return false
  } finally {
    if (behind) await book.props.vault.sync().catch(() => {})
    // Nothing that was written may get lost.
    if (failed && prompt && !answered && signal.reason !== left && !book.remains(id, pending))
      book.back(id, { ...prompt, after, text: pending.user.text })
    if (!fine && signal.reason !== left) book.hold(id, pending, answered)
    // A standalone or folder chat may have got its name.
    await end(book, id, pending, behind || (failed && answered), behind || own || folder)
  }
}
