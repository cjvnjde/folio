import type { ChatMessage, EditOutcome, RunEvent, Thread } from '../../api'
import { noteRemembered } from '../../memory/lines'
import type { Vault } from '../../sync/types'
import type { Request } from './ask'
import type { Book } from './book'
import { message } from './pending'
import type { Taken } from './takeChanges'

const outcomes: Partial<Record<EditOutcome, string>> = {
  skipped: 'Changes skipped. Nothing was applied.',
  partial: 'Some changes were applied. Check the affected notes.',
}

// An edit moves the thread to its new text. Wait until that is saved and read
// the store, since the rendered copy can still be behind.
async function reply(vault: Vault, thread: Thread, answer: ChatMessage, signal?: AbortSignal) {
  // The server refuses a comment with more than this, such as what the answer cost.
  const { id, author, text, at } = answer
  await vault.flush()
  const { threads } = await vault.read(thread.documentId)
  signal?.throwIfAborted()
  const live = threads?.find((t) => t.id === thread.id)
  if (!live) throw new Error('The original thread is unavailable.')
  await vault.thread({ ...live, messages: [...live.messages, { id, author, text, at }], updatedAt: at })
}

/**
 * Keeps an answer with what became of its changes: in the chat of its question, or in the thread of
 * the comment. The server has done the latter when it made the changes.
 */
export async function record(
  book: Book,
  request: Request,
  question: ChatMessage,
  result: RunEvent,
  { by, applied }: Taken,
) {
  const { id, key, discussion, thread, conversationId, image, signal } = request
  const changed = applied?.outcome === 'applied' || applied?.outcome === 'partial'
  if (applied?.missed)
    book.setMissed(key, discussion, { text: question.text, passages: question.passages }, `${id}-ai`)
  if (applied?.error) book.setError(key, discussion, applied.error, `${id}-ai`)
  const answer: ChatMessage = {
    ...message(
      id,
      'ai',
      (applied && outcomes[applied.outcome]) ?? [result.reply, applied?.links].filter(Boolean).join('\n\n'),
    ),
    activity: changed ? result.activity : result.activity?.map((one) => ({ ...one, changes: undefined })),
    tasks: result.tasks,
    remembered: result.remembered,
    sources: result.sources,
    cost: result.cost,
    soFar: result.soFar,
    contextUsed: result.contextUsed,
    contextLimit: result.contextLimit,
  }
  noteRemembered(result.remembered)
  if (!thread) return book.addTurn(key, conversationId!, question, answer)
  // What can be compared later. In a chat that is in the activity. A picture or a size
  // shows its change by itself.
  const edits = image ? [] : (result.edits ?? []).filter((edit) => !edit.layout)
  book.addWork(key, answer.id, { activity: answer.activity, edits: changed ? edits : [] })
  // The thread has to tell about an edit that is already in the note, also after a stop.
  if (by !== 'server') await reply(book.props.vault, thread, answer, changed ? undefined : signal)
}
