import {
  claimChanges,
  reportOutcome,
  statusOf,
  type CanvasCall,
  type ChangesClaim,
  type ChangesSaved,
  type ChatMessage,
  type Document,
  type EditOutcome,
  type Entry,
  type Passage,
  type RunEvent,
  type RunInfo,
  type Thread,
} from '../api'
import { errorMessage } from '../lib/errors'
import { matches, scope } from '../markdown/passages'
import type { Vault } from '../sync/types'
import { abortable } from './abortable'
import type { Book } from './book'
import { lookAtCanvas } from './canvas'
import { applyChange, resizeBlocks, validate } from './changes'
import { passageMentions } from './context'
import type { PromptDraft } from './drafts'
import { commentOnImage } from './images'
import { modelSettings, unavailable } from './models'
import { chatEnd, conversation, type Pending } from './pageState'
import { follow, left, run } from './run'
import type { AssistantProps } from './types'
import { shownChat } from './versions'
import { prepareWorkspace } from './workspace'

/** What goes along with a prompt or a comment. */
export interface Extras {
  /** Files that the assistant may read. */
  autoIds?: string[]
  /** Files that it only gets to know the names of. */
  linkIds?: string[]
  /** MCP servers that the message mentions. Only this message can use them. */
  servers?: string[]
  /** The picture a comment is about. */
  image?: Entry
  /** Save the comment without asking the assistant. */
  commentOnly?: boolean
  /** A message to send again, maybe with another text, in place of the unsent prompt. */
  again?: Again
}

export interface Again {
  /** The message before that. */
  id: string
  text: string
  passages?: Passage[]
  /** The answer before it, or nothing for the first message. */
  after: string
}

/** A message with the note as it was when it was sent. What the answer does is checked against that. */
interface Request extends Extras {
  /** Names the run and, as on the server, the two messages of the turn. */
  id: string
  doc: Document
  text: string
  prompt: PromptDraft
  question: string
  passages?: Passage[]
  /** A comment belongs to a thread, a prompt to a conversation. */
  thread?: Thread
  conversationId?: string
  /** The answer that a prompt follows. */
  after?: string
  signal: AbortSignal
  /** The workspace, for as long as the page is not left. */
  current: () => AssistantProps | undefined
}

/** What became of the changes an answer proposed. */
interface Applied {
  outcome: EditOutcome
  /** The note had changed meanwhile, and the edits no longer fit it. */
  missed?: boolean
  error?: string
}

const outcomes: Partial<Record<EditOutcome, string>> = {
  skipped: 'Changes skipped. Nothing was applied.',
  partial: 'Some changes were applied. Check the affected notes.',
}

// The server gives the messages of a chat the same IDs (internal/ai/history.go),
// so its copy of the history replaces this one unseen.
const message = (requestId: string, author: 'user' | 'ai', text: string): ChatMessage => ({
  id: `${requestId}-${author}`,
  author,
  text,
  at: new Date().toISOString(),
})

function quotedPassages({ text, passages }: PromptDraft) {
  const quoted = new Set(passageMentions(text, passages).map((mention) => mention.passage))
  return quoted.size ? [...quoted] : undefined
}

// The passages of a message that is sent again, where their text is now.
function moved(text: string, passages: Passage[] = []) {
  return passages.map((passage) => {
    if (matches(text, passage)) return passage
    const from = text.indexOf(passage.quote)
    if (from < 0 || text.indexOf(passage.quote, from + 1) > 0) return passage
    return { ...passage, from, to: from + passage.quote.length }
  })
}

// What the assistant reads has to be on the server first.
async function ask(
  book: Book,
  request: Request,
  progress: (update: Partial<Pending>) => void,
): Promise<RunEvent | undefined> {
  const { doc, thread, question, image, signal, autoIds = [], linkIds = [], servers } = request
  const { vault } = book.props
  signal.throwIfAborted()
  if (thread || autoIds.length || linkIds.length || !doc.revision) {
    await abortable(vault.flush(), signal)
    await abortable(vault.sync(), signal)
  }
  const baseRevision = doc.revision || (await abortable(vault.read(doc.id), signal)).revision
  if (!baseRevision) throw new Error('Sync this note before sending to AI.')
  if (image && thread)
    return commentOnImage(request.current, thread, image, question, signal, () => progress({ image: true }))
  return run(
    {
      requestId: request.id,
      documentId: doc.id,
      baseRevision,
      text: request.text,
      ...modelSettings(book.props, request.prompt),
      prompt: question,
      theme: book.props.dark ? 'dark' : 'light',
      passages: request.passages,
      selection: thread && scope(thread),
      autoIds,
      linkIds,
      servers: servers?.length ? servers : undefined,
      conversationId: request.conversationId,
      threadId: thread?.id,
      after: request.after?.replace(/-ai$/, ''),
    },
    signal,
    {
      update: progress,
      look: (call) => lookAtCanvas(() => book.props.vault, book.props.dark, call),
      compacted: (value) => book.compacted(doc.id, request.conversationId, value),
    },
  )
}

// Whether a picture that a comment changed is still the one in the note.
function shows({ vault }: AssistantProps, doc: Document, image: Entry) {
  return (
    vault.doc?.path === doc.path &&
    vault.entries.some(
      (entry) =>
        !entry.deleted && entry.id === image.id && entry.hash === image.hash && entry.path === image.path,
    )
  )
}

// Tells the server who saves what came of a run. It asks again when the answer gets
// lost, because the server may have given the changes to this page.
async function claim(id: string, claim: ChangesClaim): Promise<ChangesSaved> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await claimChanges(id, claim, AbortSignal.timeout(5000))
    } catch (error) {
      if (statusOf(error)) throw error
      if (attempt === 3)
        throw new Error('The connection was lost. The server saves the changes.', { cause: error })
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
    }
  }
}

// Changes the open note, then the other files. Those stay as they are when the
// note cannot be changed.
async function applyAnswer(
  book: Book,
  request: Request,
  { edits = [], actions = [] }: RunEvent,
): Promise<Applied> {
  const { doc, text, passages, thread, image, signal } = request
  const limits = thread ? [thread] : passages
  let applied = false
  try {
    const steps = actions.length ? await prepareWorkspace(() => book.props, actions, signal) : []
    const props = request.current()
    if (!props) throw new Error('The original note is no longer open.')
    if (edits.some((edit) => edit.layout)) {
      resizeBlocks(props, text, edits, limits, thread)
      applied = true
    } else if (edits.length) {
      const patches = validate(text, edits, limits)
      if (!patches.length) throw new Error('Empty edit.')
      applied = (!image || shows(props, doc, image)) && applyChange(props, doc.id, text, patches, thread)
      if (!applied) return { outcome: 'skipped', missed: true }
    }
    for (const step of steps) {
      signal.throwIfAborted()
      await step()
      applied = true
    }
    return { outcome: applied ? 'applied' : 'skipped' }
  } catch (error) {
    return {
      outcome: applied ? 'partial' : 'skipped',
      error: signal.aborted ? 'Stopped.' : errorMessage(error),
    }
  }
}

// An edit moves the thread to its new text. Wait until that is saved and read
// the store, since the rendered copy can still be behind.
async function reply(vault: Vault, thread: Thread, answer: ChatMessage, signal?: AbortSignal) {
  await vault.flush()
  const { threads } = await vault.read(thread.documentId)
  signal?.throwIfAborted()
  const live = threads?.find((t) => t.id === thread.id)
  if (!live) throw new Error('The original thread is unavailable.')
  await vault.thread({ ...live, messages: [...live.messages, answer], updatedAt: answer.at })
}

/**
 * Sends the comment on a thread or, without one, the page's prompt. Saves the
 * comment, asks the assistant, makes the changes it proposes and keeps its
 * answer. The page's state shows how far it is and what went wrong.
 */
export async function submit(book: Book, doc: Document, thread?: Thread, extras: Extras = {}) {
  const { id } = doc
  const page = book.get(id)
  const { editor, vault } = book.props
  if (!editor.current || vault.doc?.id !== id || page.pending) return
  const text = editor.current.getText()
  const { again } = extras
  const { inputs } = page.drafts
  let { prompt } = page.drafts
  if (again) prompt = { ...prompt, text: again.text, passages: moved(text, again.passages) }
  const question = thread ? inputs[thread.id]?.text : prompt.text
  const ai = !extras.commentOnly && !unavailable(book.props)
  if (!question?.trim() || (!thread && !ai)) return

  const passages = thread ? undefined : quotedPassages(prompt)
  const lane = thread?.id ?? 'page'
  const quoted = thread ? [thread] : (passages ?? [])
  if (!quoted.every((range) => matches(text, range)) || (thread && thread.status !== 'open')) {
    book.setError(id, lane, 'The passage changed. Select it again before sending.')
    return
  }

  const controller = new AbortController()
  const { signal } = controller
  const conversationId = page.conversationId ?? crypto.randomUUID()
  const chat = thread ? undefined : conversation(page)
  // The assistant gets the chat as it shows.
  const after = again?.after ?? (chat && (shownChat(chat, chatEnd(page)).messages.at(-1)?.id ?? ''))
  const request: Request = {
    ...extras,
    id: crypto.randomUUID(),
    doc,
    text,
    prompt,
    question,
    passages,
    thread,
    conversationId: thread ? undefined : conversationId,
    after,
    signal,
    current: book.visiting(id),
  }
  const user = {
    ...message(request.id, 'user', question),
    passages,
    after: after === chat?.messages.at(-1)?.id ? undefined : after,
  }
  const pending: Pending = { ai, threadId: thread?.id, user, controller, after }
  // Only for the message that is on its way: a late word of an earlier one changes nothing.
  const progress = (update: Partial<Pending>) => {
    if (book.get(id).pending?.controller === controller) book.set(id, { pending: { ...pending, ...update } })
  }
  const discussion = thread?.id ?? conversationId
  book.set(id, {
    pending,
    conversationId: thread ? page.conversationId : conversationId,
    editing: thread ? page.editing : undefined,
  })
  book.setError(id, lane, '')
  book.setMissed(id, discussion)
  // The run ended while this page was cut off. The server has saved what came of it.
  let behind = false
  try {
    if (thread) {
      await vault.thread({ ...thread, messages: [...thread.messages, user], updatedAt: user.at })
      book.discard(id, thread.id)
    }
    if (!ai) return
    const result = await ask(book, request, progress)
    signal.throwIfAborted()
    if (!result) {
      behind = true
      return
    }

    // What can be compared later. A picture or a size shows its change by itself.
    const edits = extras.image ? [] : (result.edits ?? []).filter((edit) => !edit.layout)
    const changes = !!(result.edits?.length || result.actions?.length)
    if (changes) progress({ progress: 'Applying changes…' })
    // The server keeps the changes, and the answer to a comment, until somebody saves
    // them: this page while it shows the note, or else the server itself. It knows
    // nothing of a comment on a picture.
    const kept = !(thread && extras.image) && (changes || !!thread)
    const saved = kept
      ? await claim(request.id, request.current() ? { by: crypto.randomUUID() } : {})
      : undefined
    const mine = !saved || !!saved.taken
    let applied: Applied | undefined
    if (!mine) {
      await vault.sync()
      if (saved.outcome) applied = { outcome: saved.outcome, error: saved.error }
    } else if (changes) applied = await applyAnswer(book, request, result)
    if (applied?.missed) book.setMissed(id, discussion, { text: question, passages })
    if (applied?.error) book.setError(id, lane, applied.error)
    const answer: ChatMessage = {
      ...message(request.id, 'ai', (applied && outcomes[applied.outcome]) ?? result.reply ?? ''),
      activity: result.activity,
      tasks: result.tasks,
    }
    const changed = applied && applied.outcome !== 'skipped'
    if (changed && edits.length) book.addEdits(id, answer.id, edits)
    if (!thread) {
      book.addTurn(id, conversationId, user, answer)
      if (!again) book.sent(id, question)
    }
    // The thread has to tell about an edit that is already in the note, also after a stop.
    else if (mine) await reply(book.props.vault, thread, answer, changed ? undefined : signal)
    if (saved?.taken) {
      try {
        await reportOutcome(request.id, applied?.outcome ?? 'applied', AbortSignal.timeout(5000))
      } catch {
        if (!thread) book.setError(id, lane, 'Could not confirm the change status in chat history.')
      }
    }
  } catch (error) {
    if (error !== left && (!signal.aborted || book.props.preferences.enabled))
      book.setError(id, lane, signal.aborted && error === signal.reason ? 'Stopped.' : errorMessage(error))
    // Nothing that was written may get lost.
    const changed = again && chat?.messages.find((m) => m.author === 'user' && m.id === again.id)
    if (changed && changed.text !== question) book.set(id, { editing: { id: changed.id, text: question } })
  } finally {
    if (behind) await catchUp(book, id, again ? undefined : question)
    const unread = thread ? book.get(id).unread : !signal.aborted
    book.set(id, { pending: undefined, unread })
    if (behind) void book.refresh(id)
  }
}

/** Gets what the server saved without this page. The chat itself comes with a refresh. */
async function catchUp(book: Book, id: string, question?: string) {
  await book.props.vault.sync().catch(() => {})
  if (question) book.sent(id, question)
}

/**
 * Follows a run that this page did not start, or that it lost: after a reload, on
 * another device, or when the server started again. The server makes its changes.
 */
export async function adopt(book: Book, id: string, info: RunInfo) {
  const { threadId, conversationId, prompt, passages } = info
  const after = info.after && `${info.after}-ai`
  const lane = threadId ?? 'page'
  const controller = new AbortController()
  const { signal } = controller
  const user = { ...message(info.id, 'user', prompt), at: info.at, passages }
  const pending: Pending = { ai: true, threadId, user, controller, after }
  book.set(id, { pending, conversationId: threadId ? book.get(id).conversationId : conversationId })
  try {
    const watch = {
      update: (update: Partial<Pending>) => {
        if (book.get(id).pending?.controller === controller)
          book.set(id, { pending: { ...pending, ...update } })
      },
      look: (call: CanvasCall) => lookAtCanvas(() => book.props.vault, book.props.dark, call),
    }
    if (await follow(info.id, signal, watch, true)) await claimChanges(info.id, { watching: true }, signal)
    await catchUp(book, id, prompt)
  } catch (error) {
    if (error !== left) book.setError(id, lane, signal.aborted ? 'Stopped.' : errorMessage(error))
  } finally {
    const unread = threadId ? book.get(id).unread : !signal.aborted
    book.set(id, { pending: undefined, unread })
    if (!signal.aborted) void book.refresh(id)
  }
}
