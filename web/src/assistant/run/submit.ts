import {
  reportOutcome,
  type CanvasCall,
  type ChatMessage,
  type Document,
  type EditOutcome,
  type Entry,
  type OpenFile,
  type Passage,
  type ProposedEdit,
  type RunEvent,
  type RunInfo,
  type RunMessage,
  type Thread,
} from '../../api'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { findParts, isThere, noteOfPart, scope } from '../../markdown/passages'
import type { LayoutEdit } from '../../editor/types'
import type { Vault } from '../../sync/types'
import { abortable } from './abortable'
import type { Book } from './book'
import { lookAtCanvas } from './canvas'
import { applyChange, edited, follow as followEdits, resizeBlocks, validate, validateSizes } from './changes'
import { noteRemembered } from '../../memory/lines'
import { contextFiles, sharedBy } from '../message/context'
import { isBlank, type PromptDraft, type Waiting } from '../message/drafts'
import { drawOn, savedMarks, warmUp } from './images'
import { modelSettings, unavailable } from '../state/models'
import { chatOf } from '../state/ownChat'
import { chatEnd, type Pending } from '../state/pageState'
import { claim, follow, run, RunError, savedByServer } from './run'
import type { AssistantProps } from '../state/types'
import { shownChat } from '../state/versions'
import { changeNote, fitsNow, prepareWorkspace } from './workspace'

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

/** A message with its note as that was when it was sent. What the answer does is checked against that. */
interface Request {
  /** Names the run and, as on the server, the two messages of the turn. */
  id: string
  /** Where the message belongs: the note of the chat or the comment, or the key of the chat. */
  key: string
  /** The note that it is about, which can be another one that is open beside the chat. */
  doc: Document
  /** The ID of that. Not set if the message is about no note. */
  about?: string
  text: string
  /** The model for it, and how long it thinks. Comments have the workspace's defaults. */
  model?: PromptDraft
  question: string
  passages?: Passage[]
  /** The file that covers the note. */
  open?: OpenFile
  image?: Entry
  /** Files that the assistant may read. */
  autoIds?: string[]
  /** Files that it only gets to know the names of. */
  linkIds?: string[]
  /** MCP servers that the message mentions. Only this message can use them. */
  servers?: string[]
  /** Skills explicitly invoked with "/" in this message. */
  skills?: string[]
  /** A comment belongs to a thread, a prompt to a conversation. */
  thread?: Thread
  conversationId?: string
  joined?: string[]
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
  /** Links to a picture before and after. */
  links?: string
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

type Progress = Partial<Pending> & { message?: RunMessage }

// Shows how far a message is, but only while it is on its way: a late word of an
// earlier one changes nothing. What was added to it no longer waits.
function reporter(book: Book, id: string, pending: Pending) {
  return ({ message, started, joined, ...update }: Progress) => {
    if (book.get(id).pending?.controller !== pending.controller) return
    if (started) Object.assign(pending, { started, joined })
    if (message && message.prompt !== pending.user.text) {
      pending.user = { ...pending.user, text: message.prompt }
      book.unqueue(id, ...message.added)
    }
    book.set(id, { pending: { ...pending, ...update } })
  }
}

// What the assistant reads has to be on the server first.
async function ask(
  book: Book,
  request: Request,
  progress: (update: Progress) => void,
): Promise<RunEvent | undefined> {
  const { key, doc, about, thread, question, open, image, signal } = request
  const { autoIds = [], linkIds = [], servers, skills } = request
  const { vault } = book.props
  signal.throwIfAborted()
  if (thread || open || autoIds.length || linkIds.length || skills?.length || !doc.revision) {
    await abortable(vault.flush(), signal)
    await abortable(vault.sync(), signal)
  }
  const baseRevision = about
    ? doc.revision || (await abortable(vault.read(about), signal)).revision
    : undefined
  if (about && !baseRevision) throw new Error('Sync this note before sending to AI.')
  return run(
    {
      requestId: request.id,
      documentId: chatOf(key) ? undefined : key,
      pageId: about === key ? undefined : about,
      baseRevision,
      text: request.text,
      ...modelSettings(book.props, request.model ?? { text: '' }),
      prompt: question,
      theme: book.props.dark ? 'dark' : 'light',
      passages: request.passages,
      open,
      selection: thread && scope(thread),
      autoIds,
      linkIds,
      servers: servers?.length ? servers : undefined,
      skills: skills?.length ? skills : undefined,
      conversationId: request.conversationId,
      joined: request.joined,
      threadId: thread?.id,
      picture: image && { id: image.id, hash: image.hash, marks: await savedMarks(vault, image, signal) },
      after: request.after?.replace(/-ai$/, ''),
    },
    signal,
    {
      started(sent = request.joined) {
        progress({ started: true, joined: sent })
        book.unqueue(key, ...(sent ?? []))
      },
      update: progress,
      look: (call) => lookAtCanvas(() => book.props.vault, book.props.dark, call),
      compacted: (value) => book.compacted(key, request.conversationId, value),
      unmade: (reason) => book.setError(key, request.conversationId!, reason),
    },
  )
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

// A new size for a picture that then also gets a drawing. The server doesn't know the new link.
function afterDrawing(text: string, size: ProposedEdit, drawn: ProposedEdit): ProposedEdit {
  const quote = edited(text, [drawn], size)
  return { ...size, ...followEdits(size, [drawn]), expected: quote, replacement: quote }
}

// Changes the note of the message, which can be behind another one by now, then the other files.
// Those stay as they are when the note cannot be changed. A size that doesn't fit keeps nothing
// else from being done.
async function applyAnswer(
  book: Book,
  request: Request,
  { edits = [], actions = [] }: RunEvent,
): Promise<Applied> {
  const { doc, key, text, passages, thread, image, signal } = request
  const quoted = passages?.filter((part) => noteOfPart(part, key) === doc.id)
  const limits = quoted?.length ? quoted : undefined
  let sizes = edits.filter(({ layout }) => layout)
  edits = edits.filter(({ layout }) => !layout)
  let applied = false
  let links: string | undefined
  let unsized: unknown
  try {
    if (image && edits.length) {
      if (edits[0].draw) {
        const drawn = await drawOn(book.props, doc.path, image, edits[0], signal)
        edits = [drawn.edit]
        links = drawn.links
        sizes = sizes.map((size) => afterDrawing(text, size, drawn.edit))
      }
      // The copy that the server made is not here yet.
      await abortable(book.props.vault.sync(), signal)
      const there = edits.filter(({ from, to }) => !thread || (from >= thread.from && to <= thread.to))
      await warmUp(book.props, doc.path, edited(text, there, thread))
    }
    const steps = actions.length ? await prepareWorkspace(() => book.props, actions, signal) : []
    // The server gave the changes to this page, and nobody else makes them. So it also does when
    // the owner has left the note meanwhile.
    const props = book.isMounted ? book.props : undefined
    if (!props) throw new Error('The original note is no longer open.')
    const patches = validate(text, edits, limits)
    if (edits.length && !patches.length) throw new Error('Empty edit.')
    const blocks = validateSizes(text, patches, sizes, limits)
    if (props.vault.doc?.id !== doc.id && edits.length + blocks.length) {
      const now = () => book.props
      if (patches.length) {
        if (!(await fitsNow(now, doc.id, text, patches))) return { outcome: 'skipped', missed: true }
        await changeNote(now, doc.id, text, patches)
        applied = true
      }
      if (blocks.length) unsized = new Error('A block only gets another size while its note is open.')
    } else if (patches.length) {
      const change = (blocks?: LayoutEdit[]) =>
        (!image || shows(props, doc, image)) && applyChange(props, doc.id, text, patches, thread, blocks)
      try {
        applied = change(blocks)
      } catch (error) {
        if (!blocks.length) throw error
        unsized = error
        applied = change()
      }
      if (!applied) return { outcome: 'skipped', missed: true }
    } else if (blocks.length) {
      resizeBlocks(props, blocks, thread)
      applied = true
    }
    for (const step of steps) {
      signal.throwIfAborted()
      await step()
      applied = true
    }
    if (unsized) throw unsized
    return { outcome: applied ? 'applied' : 'skipped', links }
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
  const progress = reporter(book, id, pending)
  const discussion = prompt?.conversationId ?? thread!.id
  // The answer to a comment changes its note only while that is open.
  const current = book.visiting(about, prompt && id)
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
    const doc = open ?? (await abortable(vault.read(about!), signal))
    const sent = { id: doc.id, text: text ?? doc.text }
    const request: Request = {
      id: requestId,
      key: id,
      doc,
      about,
      text: sent.text,
      model: prompt,
      question,
      // The drafts follow the open note, but not a message that was on its way, or is sent again,
      // or whose note is closed.
      passages: pending.user.passages && findParts(pending.user.passages, id, sent),
      open: prompt?.open,
      thread,
      image: comment?.image,
      conversationId: prompt?.conversationId,
      joined: prompt?.joined,
      after: pending.user.after,
      signal,
      current,
      ...(ai && sharedBy(question, contextFiles(vault.entries, about ?? '', session.ai.servers))),
    }
    // The words of another note are read wherever they are by now.
    const quoted = thread
      ? [thread]
      : (request.passages ?? []).filter((part) => noteOfPart(part, id) === doc.id)
    if (!quoted.every((range) => isThere(request.text, range)) || (thread && thread.status !== 'open'))
      throw new Error('A quote from the note has changed. Select it again before sending.')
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

    const changes = !!(result.edits?.length || result.actions?.length)
    if (changes) progress({ progress: 'Applying changes…' })
    // The server keeps the changes, and the answer to a comment, until somebody saves
    // them: this page while it shows the note or the chat, or else the server itself.
    const kept = changes || !!thread
    const saved = kept
      ? await claim(requestId, current() ? { by: crypto.randomUUID() } : {}, signal, progress)
      : undefined
    const mine = !saved || !!saved.taken
    let applied: Applied | undefined
    if (!mine) {
      await vault.sync()
      if (saved.outcome) applied = { outcome: saved.outcome, error: saved.error }
    } else if (changes) applied = await applyAnswer(book, request, result)
    const changed = applied?.outcome === 'applied' || applied?.outcome === 'partial'
    const { user } = pending
    if (applied?.missed) book.setMissed(id, discussion, { text: user.text, passages: user.passages })
    if (applied?.error) book.setError(id, discussion, applied.error)
    const answer: ChatMessage = {
      ...message(
        requestId,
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
    // What can be compared later. In a chat that is in the activity. A picture or a size
    // shows its change by itself.
    const edits = thread && !request.image ? (result.edits ?? []).filter((edit) => !edit.layout) : []
    if (thread) book.addWork(id, answer.id, { activity: answer.activity, edits: changed ? edits : [] })
    if (prompt) book.addTurn(id, prompt.conversationId, user, answer)
    // The thread has to tell about an edit that is already in the note, also after a stop.
    else if (mine) await reply(book.props.vault, thread!, answer, changed ? undefined : signal)
    if (saved?.taken) {
      try {
        await reportOutcome(requestId, applied?.outcome ?? 'applied', AbortSignal.timeout(5000))
      } catch {
        if (prompt) book.setError(id, discussion, 'Could not confirm the change status in chat history.')
      }
    }
    const activeHere = thread
      ? !!current()
      : book.isMounted && book.chat === id && book.get(id).conversationId === prompt?.conversationId
    if (result.ui?.length && activeHere && !signal.aborted && !applied?.error && !applied?.missed && mine) {
      const fromChat = prompt?.conversationId
        ? { id: prompt.conversationId, documentId: own ? undefined : id, folder: folder || undefined }
        : undefined
      void Promise.resolve(book.props.onUIAction?.(result.ui, fromChat)).catch((error) =>
        book.props.onError(errorMessage(error)),
      )
    }
    // Otherwise the owner looks at it first, before the next message goes out.
    return !signal.aborted && !applied?.error && !applied?.missed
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

/**
 * Ends a message. When only the server has its answer, it stays on its way until the history
 * is here, or it would be gone until then. A comment has its answer in the note.
 */
async function end(book: Book, id: string, pending: Pending, onServer: boolean, refresh: boolean) {
  // A chat that was deleted meanwhile must not come back.
  if (pending.controller.signal.reason === left) return
  const missing = onServer && !!pending.conversationId
  if (!missing) book.over(id, pending)
  if (missing || refresh) await book.refresh(id, missing ? pending : undefined)
  // Not awaited, because the next message can go out already.
  book.catchUp(id)
}

/** What a page shows of a run that it did not start. */
export function pendingRun(info: RunInfo): Pending {
  const { id, threadId, conversationId, pageId, prompt, passages, open, at, after } = info
  return {
    ai: true,
    threadId,
    conversationId: threadId ? undefined : conversationId,
    user: { ...message(id, 'user', prompt), at, passages, pageId },
    controller: new AbortController(),
    after: after && `${after}-ai`,
    page: pageId,
    open: open?.id,
  }
}

/**
 * Follows a run that this page did not start, or that it lost: after a reload, on
 * another device, or when the server started again. The server makes its changes.
 * Tells whether the answer came.
 */
export async function adopt(
  book: Book,
  id: string,
  info: RunInfo,
  shown = pendingRun(info),
): Promise<boolean> {
  const pending: Pending = { ...shown, started: true }
  const { conversationId: chat, controller, user } = pending
  const { signal } = controller
  const discussion = (info.threadId ?? info.conversationId)!
  // What waits goes out after it.
  book.set(id, { pending, conversationId: book.get(id).conversationId ?? chat, paused: false })
  book.setError(id, discussion, '')
  book.goesOn(id, info)
  let answered = false
  try {
    const watch = {
      update: reporter(book, id, pending),
      look: (call: CanvasCall) => lookAtCanvas(() => book.props.vault, book.props.dark, call),
    }
    const saved = (await follow(info.id, signal, watch, true)) && (await savedByServer(info.id, signal))
    await book.props.vault.sync().catch(() => {})
    answered = true
    if (!saved?.error) return true
    // The owner looks at it first, before the next message goes out.
    book.setError(id, discussion, saved.error)
    book.set(id, { paused: true })
    return false
  } catch (error) {
    if (error === left) return false
    if (error instanceof RunError) book.failed(id, { ...info, error: error.message })
    else book.setError(id, discussion, signal.aborted ? 'Stopped.' : errorMessage(error))
    book.set(id, { paused: true })
    const { prompt } = book.get(id).drafts
    const { model, reasoningEffort } = prompt
    // It can come from another device. Then it must not wait here among other messages.
    if (chat && (signal.aborted || (isBlank(prompt) && book.get(id).conversationId === chat)))
      book.back(id, {
        id: info.id,
        conversationId: chat,
        text: pending.user.text,
        passages: user.passages,
        page: info.pageId,
        model,
        reasoningEffort,
      })
    return false
  } finally {
    await end(book, id, pending, answered, !signal.aborted)
  }
}
