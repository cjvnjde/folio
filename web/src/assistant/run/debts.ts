import { reportOutcome, returnChanges, statusOf, type EditOutcome } from '../../api'
import { left } from '../../lib/left'
import type { Session } from '../../session/session'
import { getPrivate, listPrivate, namespace, putPrivate } from '../../sync/storage'
import { abortable } from './abortable'
import type { Request } from './ask'
import type { Book } from './book'

// Who takes the changes of an answer owes the server word of what became of them. Until that
// comes, the server keeps them, and nobody else makes them. But a page can be closed at any moment.
// So a trusted browser notes the debt before it takes them, and how far it got:
//
//   - A page that is closed before it has begun gives them back in its last moment.
//   - Otherwise the next page does, also after a crash or without a connection. What the page before
//     it stored goes to the server first, which then sees what is made already, and makes the rest.
//
// A lock tells the debts of a page that is still there from those that one left behind.

interface Note {
  /** The run of the answer. */
  id: string
  /** The name that the page has for the server. */
  by: string
  /** Where the message belongs. What goes wrong shows there. */
  key: string
  discussion: string
  /** Some of the changes can be made. */
  begun?: boolean
  /** What became of them, once what the page made is stored. */
  outcome?: EditOutcome
}

const prefix = 'owed:'
const patience = 5000

/** Keeps a debt from other tabs for as long as this page looks after it. Gives what ends that. */
async function hold(session: Session, id: string) {
  if (!session.trusted || !navigator.locks) return () => {}
  return new Promise<() => void>((held) => {
    const work = () => new Promise<void>((end) => held(end))
    navigator.locks.request(lockOf(session, id), work).catch(() => held(() => {}))
  })
}
const lockOf = (session: Session, id: string) => `${namespace(session)}:${prefix}${id}`

async function report(id: string, outcome: EditOutcome) {
  try {
    await reportOutcome(id, outcome, AbortSignal.timeout(patience))
  } catch (error) {
    // The server knows it already, or the chat is gone.
    if (statusOf(error) !== 409) throw error
  }
}

/** Pays a debt: tells what became of the changes, or lets the server make those that are missing. */
async function pay(book: Book, { id, by, key, discussion, begun, outcome }: Note) {
  if (outcome) return report(id, outcome)
  // The server can only tell what is made already when it has all of it.
  if (begun) await book.props.vault.sync()
  const { error } = await returnChanges(id, by, begun)
  if (error) book.setError(key, discussion, error, `${id}-ai`)
}

/** What this page owes for the changes of one answer. */
export class Debt {
  /** Aborts when the message is stopped or the page is closed. Nothing may be made after that. */
  readonly signal: AbortSignal
  private readonly closing = new AbortController()
  private stored = false

  constructor(
    private readonly book: Book,
    private note: Note,
    signal: AbortSignal,
    private readonly over: () => void,
  ) {
    this.signal = AbortSignal.any([signal, this.closing.signal])
  }

  get by() {
    return this.note.by
  }

  private get session() {
    return this.book.props.session
  }

  /** Stores how far the page is. Without a place to store it, it goes on, and only a page that stays can pay. */
  private async write(note: Note) {
    if (!this.session.trusted) return
    try {
      await putPrivate(this.session, prefix + note.id, note)
      this.stored = true
    } catch {
      this.stored = false
    }
  }

  start = () => this.write(this.note)

  /** Call it right before the first change. */
  begin = async () => {
    if (this.note.begun) return
    this.signal.throwIfAborted()
    const note = { ...this.note, begun: true }
    await this.write(note)
    this.signal.throwIfAborted()
    this.note = note
  }

  /** The page is closed. Only what is under way at once can still reach the server. */
  close() {
    this.closing.abort(left)
    const { id, by, begun } = this.note
    if (!begun || !this.session.trusted) void returnChanges(id, by, begun).catch(() => {})
  }

  /** Gives the changes back to the server. When that fails, the next page does it. */
  async giveBack() {
    try {
      await pay(this.book, this.note)
      await this.end()
    } catch {
      this.over()
    }
  }

  /**
   * Tells the server what became of the changes, once all that was made is stored. Gives false when
   * it doesn't know, and nobody will tell it later.
   */
  async tell(outcome: EditOutcome) {
    const { vault } = this.book.props
    try {
      // A browser that stores nothing has to send it first.
      const safe = () => (this.session.trusted ? vault.flush() : vault.sync())
      if (this.note.begun) await abortable(safe(), AbortSignal.timeout(patience))
      await this.write({ ...this.note, outcome })
      await report(this.note.id, outcome)
      await this.end()
      return true
    } catch {
      this.over()
      return this.stored
    }
  }

  /** The server has made them, or knows what became of them. */
  async end() {
    if (this.stored) await putPrivate(this.session, prefix + this.note.id, undefined).catch(() => {})
    this.over()
  }

  /** Leaves it to the next page to ask the server about them. */
  leave() {
    this.over()
  }
}

/** The debts of this page, and of those before it in this browser. */
export class Debts {
  private readonly open = new Set<Debt>()
  constructor(private readonly book: Book) {}

  /** Notes that this page is about to take the changes of an answer. */
  async owe({ id, key, discussion, signal }: Request) {
    const letGo = await hold(this.book.props.session, id)
    const debt = new Debt(this.book, { id, by: crypto.randomUUID(), key, discussion }, signal, () => {
      this.open.delete(debt)
      letGo()
    })
    this.open.add(debt)
    await debt.start()
    return debt
  }

  /** The page is closed. */
  close = () => {
    for (const debt of this.open) debt.close()
  }

  /** Pays what closed pages left behind, and what this one could not. Call it with a connection. */
  async settle() {
    const { session } = this.book.props
    // Without the locks, a tab that makes the changes right now looks like one that is gone.
    if (!session.trusted || !navigator.locks) return
    for (const { id } of await listPrivate<Note>(session, prefix))
      await navigator.locks.request(lockOf(session, id), { ifAvailable: true }, async (free) => {
        // Another tab can have paid it since.
        const note = free && (await getPrivate<Note>(session, prefix + id))
        if (!note) return
        try {
          await pay(this.book, note)
          await putPrivate(session, prefix + id, undefined)
        } catch {
          // The next time will do.
        }
      })
  }
}
