import type { ChatMessage, Document, Entry, RunEvent, Thread } from '../../api'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { contextFiles, sharedBy } from '../message/context'
import type { Waiting } from '../message/drafts'
import { unavailable } from '../state/models'
import { chatOf } from '../state/ownChat'
import { chatEnd, type Pending } from '../state/pageState'
import { shownChat } from '../state/versions'
import { abortable } from './abortable'
import { ask, prepare, type Request, type Unread } from './ask'
import type { Book } from './book'
import { end, message, reporter } from './pending'
import { record } from './record'
import { RunError } from './run'
import { takeChanges, tellOutcome } from './takeChanges'

/** A message in the page's chat. */
export interface Prompt extends Waiting {
  /** The answer before it, or nothing for the first message. Without it, the chat as it shows. */
  after?: string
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
    : book.isMounted && book.chat === key && book.get(key).conversationId === id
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
  if (page.pending || (thread && !open)) return false
  const question = prompt?.text ?? page.drafts.inputs[thread!.id]?.text
  const ai = !comment?.commentOnly && !unavailable(book.props)
  if (!question?.trim() || (prompt && !ai)) return false

  const controller = new AbortController()
  const { signal } = controller
  const text = !about ? '' : open && editor.current!.getText()
  const chat = page.conversations.find(({ id }) => id === prompt?.conversationId)
  const last = chat?.messages.at(-1)?.id
  // The assistant gets the chat as it shows.
  const after = prompt?.after ?? (chat && (shownChat(chat, chatEnd(page, chat.id)).messages.at(-1)?.id ?? ''))
  const requestId = prompt?.id ?? crypto.randomUUID()
  const pending: Pending = {
    ai,
    threadId: thread?.id,
    conversationId: prompt?.conversationId,
    user: {
      ...message(requestId, 'user', question),
      passages: prompt?.passages?.length ? prompt.passages : undefined,
      after: after === last ? undefined : after,
      pageId: prompt?.page,
    },
    controller,
    after: after ?? '',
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
    after: pending.user.after,
    signal,
    // The answer to a comment changes its note only while that is open.
    current: book.visiting(about, prompt && id),
    ...(ai && sharedBy(question, contextFiles(vault.entries, about ?? '', session.ai.servers))),
  }
  const progress = reporter(book, id, pending)
  book.set(id, {
    // A copy, or the book would not see what changes in it later.
    pending: { ...pending },
    conversationId: page.conversationId ?? prompt?.conversationId,
    editing: page.editing?.id === prompt?.was?.id ? undefined : page.editing,
  })
  book.setError(id, discussion, '')
  book.settled(id, discussion)
  book.setMissed(id, discussion)
  // The answer is there, whatever becomes of its changes.
  let answered = false
  // The run ended while this page was cut off. The server has saved what came of it.
  let behind = false
  let failed = false
  try {
    const request = prepare(sent, open ?? (await abortable(vault.read(about!), signal)), text)
    if (request.passages) pending.user = { ...pending.user, passages: request.passages }
    if (thread) {
      const { user } = pending
      await vault.thread({ ...thread, messages: [...thread.messages, user], updatedAt: user.at })
      book.discard(id, thread.id)
    }
    if (!ai) return true
    const result = await ask(book, request, progress)
    signal.throwIfAborted()
    answered = true
    book.unqueue(id, ...(pending.joined ?? []))
    if (!result) {
      behind = true
      return !book.get(id).errors[discussion]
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
    const isFine = !signal.aborted && !applied?.error && !applied?.missed
    if (isFine && by !== 'server') actInApp(book, request, result, folder)
    return isFine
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
        after: pending.user.after?.replace(/-ai$/, ''),
        error: error.message,
      })
    } else if (error !== left && (!signal.aborted || book.props.preferences.enabled))
      book.setError(
        id,
        discussion,
        signal.aborted && error === signal.reason ? 'Stopped.' : errorMessage(error),
      )
    return false
  } finally {
    if (behind) await book.props.vault.sync().catch(() => {})
    // Nothing that was written may get lost.
    if (failed && prompt && !answered && signal.reason !== left)
      book.back(id, { ...prompt, text: pending.user.text })
    // A standalone or folder chat may have got its name.
    await end(book, id, pending, behind || (failed && answered), behind || own || folder)
  }
}
