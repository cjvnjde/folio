import dayjs from 'dayjs'
import {
  allowCall,
  answerCanvas,
  answerQuestion,
  claimChanges,
  getRuns,
  runEvents,
  seeRun,
  startRun,
  statusOf,
  stopRun,
  type Activity,
  type CanvasCall,
  type CanvasResult,
  type ChangesClaim,
  type ChangesSaved,
  type Compacted,
  type OwnerAnswer,
  type OwnerQuestion,
  type RunEvent,
  type RunMessage,
  type RunRequest,
  type RunStarted,
  type ServerQuestion,
} from '../../api'
import { errorMessage } from '../../lib/errors'
import { left } from '../../lib/left'
import { ownerIsHere } from '../../lib/ownerIsHere'
import { sha256 } from '../../lib/sha256'
import { abortable } from './abortable'
import type { Pending } from '../state/pageState'
import { withoutPlan } from '../state/steps'

interface Update {
  stream: string
  progress: string
  question?: Pending['question']
  /** What the assistant did so far. */
  activity?: Activity[]
  /** The whole message, once something was added to it. */
  message?: RunMessage
}

interface Watch {
  /** The server has the message, or only some of those that it is made of. */
  started?: (sent?: string[]) => void
  /** How far the run is. It is not called any more once the run has ended. */
  update?: (value: Update) => void
  /** Looks at a canvas for the assistant. */
  look?: (call: CanvasCall) => Promise<CanvasResult>
  /** The chat got too long, and its older messages have a summary now. */
  compacted?: (value: Compacted) => void
  /** Why the server could not make the changes, when this page only watched. */
  unmade?: (reason: string) => void
}

const pause = (ms: number, signal: AbortSignal) =>
  abortable(new Promise<void>((resolve) => setTimeout(resolve, ms)), signal)

// Before a lost connection shows, and between two attempts to get it back.
const patience = 5000
const longest = 15_000
// How long all that was there takes to come again, when the server started again.
const catchUp = 150

/**
 * Sends a prompt to the server and follows its answer. Gives the last event, or
 * nothing when the run ended while this page was cut off. Then the server has
 * saved what came of it.
 */
export async function run(
  prompt: Omit<RunRequest, 'hash' | 'now'>,
  signal: AbortSignal,
  watch?: Watch,
): Promise<RunEvent | undefined> {
  const hash = await sha256(prompt.text)
  signal.throwIfAborted()
  // The date and time zone of this device, for "today" and for templates.
  const request = { ...prompt, hash, now: dayjs().format() }
  let started: RunStarted
  try {
    // The server names a run after its request, so sending it twice starts nothing new.
    started = await startRun(request, signal).catch(async (error: unknown) => {
      if (signal.aborted || statusOf(error)) throw error
      await pause(1000, signal)
      return startRun(request, signal)
    })
  } catch (error) {
    if (signal.aborted) await stop(prompt.requestId, signal)
    throw error
  }
  watch?.started?.(started.sent)
  if (!started.sent) return follow(prompt.requestId, signal, watch)
  // It waited, and this page was too late. The server makes its changes, too.
  if (await follow(prompt.requestId, signal, watch, true)) {
    const saved = await savedByServer(prompt.requestId, signal)
    if (saved?.error) watch?.unmade?.(saved.error)
  }
}

/** Waits until the server has saved the changes of a run. The answer is there in any case. */
export async function savedByServer(id: string, signal: AbortSignal) {
  try {
    return await claimChanges(id, { watching: true }, signal)
  } catch {
    if (signal.aborted) await stop(id, signal)
    signal.throwIfAborted()
  }
}

/** Stops a run that the owner doesn't want any more. After its end, the server drops its changes. */
async function stop(id: string, signal: AbortSignal) {
  if (signal.reason === left) return
  try {
    await stopRun(id, AbortSignal.timeout(4000))
  } catch (reason) {
    if (statusOf(reason) !== 404)
      throw new Error('Stopped here. Could not tell the server, so the answer may still come.', {
        cause: reason,
      })
  }
}

/** Follows a run until it ends, also when the connection gets lost or the server starts again. */
export async function follow(
  id: string,
  signal: AbortSignal,
  { update: tell, look, compacted }: Watch = {},
  watching = false,
): Promise<RunEvent | undefined> {
  // An answer to a question can fail long after the run has ended. Nobody shows it then.
  let ended = false
  let activity: Activity[] = []
  let message: RunMessage | undefined
  // What shows of the answer, to tell it again when the message changes.
  let shown: Update = { stream: '', progress: '' }
  let catching: number | undefined
  const show = (value: Update) => {
    if (!ended && catching === undefined) tell?.({ ...value, activity, message })
  }
  const update = (value: Update) => show((shown = value))
  // What shows comes back with the connection, such as a question to the owner.
  let offline = false
  function cutOff() {
    offline = true
    // The answer so far stays, and what the owner has chosen or set for a question.
    const { stream, question } = shown
    show({ stream, progress: waiting, question: question && 'server' in question ? undefined : question })
  }
  async function answer(call: CanvasCall) {
    const result = await look?.(call).catch((error: unknown) => ({ error: errorMessage(error) }))
    // Without an answer, the run goes on after a while.
    if (result) await answerCanvas(id, call.id, result, signal).catch(() => {})
  }
  function permission(question: ServerQuestion, error?: string) {
    async function answer(allow: boolean) {
      // Before the answer is sent, because the run goes on with it at once.
      update({ stream: '', progress: '' })
      try {
        await allowCall(id, question.id, allow, signal)
      } catch (reason) {
        // It waits no longer, or the message was stopped.
        if (signal.aborted || statusOf(reason) === 404) return
        permission(question, errorMessage(reason))
      }
    }
    update({
      stream: '',
      progress: '',
      question: { ...question, error, answer: (allow: boolean) => void answer(allow) },
    })
  }
  function ask(question: OwnerQuestion, error?: string) {
    async function answer(value: OwnerAnswer) {
      try {
        await answerQuestion(id, question.id, value, signal)
        return true
      } catch (reason) {
        // It was answered elsewhere, or the message was stopped.
        if (signal.aborted || shown.question?.id !== question.id) return false
        if (statusOf(reason) === 404) update({ stream: '', progress: '' })
        else ask(question, errorMessage(reason))
        return false
      }
    }
    update({ stream: '', progress: '', question: { ...question, error, answer } })
  }

  // Gives the last event, or nothing when the server turns the stream down.
  const listen = (again: boolean) =>
    // The workspace targets ES2023, before Promise.withResolvers.
    new Promise<RunEvent | undefined>((resolve, reject) => {
      const stream = runEvents(id, watching)
      let first = true
      let reply = ''
      let preview: number | undefined
      let lost: number | undefined
      function cancelPreview() {
        window.clearTimeout(preview)
        preview = undefined
      }
      function close() {
        cancelPreview()
        window.clearTimeout(lost)
        window.clearTimeout(catching)
        catching = undefined
        stream.close()
        signal.removeEventListener('abort', abort)
      }
      function abort() {
        close()
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      stream.onmessage = ({ data }) => {
        try {
          const event: RunEvent = JSON.parse(data)
          if (event.gone) {
            close()
            return resolve(undefined)
          }
          if (first && again) {
            // Everything comes from the start. What shows stays until all of it is there.
            activity = []
            shown = { stream: '', progress: '' }
            catching = window.setTimeout(() => {
              catching = undefined
              show(shown)
            }, catchUp)
          }
          first = false
          if (event.restarted) {
            cancelPreview()
            reply = ''
            activity = []
            update({ stream: '', progress: '' })
          }
          if ((event.done || event.ask || event.question) && ownerIsHere()) void seeRun(id).catch(() => {})
          if (event.error) throw new RunError(event.error)
          if (event.progress) {
            cancelPreview()
            if (!event.answered) reply = ''
            update({ stream: reply, progress: event.progress })
          }
          if (event.message) {
            message = event.message
            update(shown)
          }
          if (event.did) {
            activity =
              event.did.kind === 'plan' ? [event.did, ...withoutPlan(activity)] : [...activity, event.did]
            // The answer can have come from another device.
            update(event.did.kind === 'question' ? { stream: '', progress: '' } : shown)
          }
          if (event.compacted) compacted?.(event.compacted)
          if (event.canvas) void answer(event.canvas)
          if (event.ask) {
            cancelPreview()
            reply = ''
            permission(event.ask)
          }
          if (event.question) {
            cancelPreview()
            reply = ''
            ask(event.question)
          }
          if (event.delta) {
            reply += event.delta
            // Coalesce fast provider chunks and reconnect bursts before
            // re-rendering an increasingly long Markdown answer.
            preview ??= window.setTimeout(() => {
              preview = undefined
              update({ stream: reply, progress: '' })
            }, 50)
          }
          if (event.done) {
            ended = true
            close()
            resolve({ ...event, reply: event.reply ?? reply })
          }
        } catch (error) {
          ended = true
          close()
          reject(error)
        }
      }
      stream.onopen = () => {
        window.clearTimeout(lost)
        lost = undefined
        if (offline) update(shown)
        offline = false
      }
      stream.onerror = () => {
        // EventSource replays from the last event ID, but gives up when the server
        // is not there or knows nothing of the run.
        if (stream.readyState === EventSource.CLOSED) {
          close()
          resolve(undefined)
        } else lost ??= window.setTimeout(cutOff, patience)
      }
    })

  try {
    signal.throwIfAborted()
    let unknown = false
    for (let wait = 1000; ; wait = Math.min(wait * 2, longest)) {
      const last = await listen(wait > 1000)
      if (last || unknown) return last
      // The run is gone only if the server says so twice: a finished one is no
      // longer in this list, but its events are there for a while.
      try {
        const known = (await getRuns(signal)).find((other) => other.id === id)
        if (known?.error) throw new RunError(known.error)
        unknown = !known
        if (unknown) continue
      } catch (error) {
        if (signal.aborted || error instanceof RunError || statusOf(error) === 401) throw error
      }
      if (wait > patience) cutOff()
      await pause(wait, signal)
    }
  } catch (error) {
    ended = true
    if (signal.aborted) await stop(id, signal)
    throw error
  }
}

const waiting = 'Waiting for the connection…'

/** The run itself failed, not the way to it. The server keeps it, so it can go on. */
export class RunError extends Error {}

/**
 * Tells the server who saves what came of a run. It asks again until an answer comes,
 * because the server may have given the changes to this page, and then nobody else
 * saves them.
 */
export async function claim(
  id: string,
  claim: ChangesClaim,
  signal: AbortSignal,
  tell?: (value: { progress: string }) => void,
): Promise<ChangesSaved> {
  try {
    for (let wait = 1000; ; wait = Math.min(wait * 2, longest)) {
      try {
        return await abortable(claimChanges(id, claim, AbortSignal.timeout(5000)), signal)
      } catch (error) {
        if (signal.aborted || statusOf(error)) throw error
        if (wait > 1000) tell?.({ progress: waiting })
        await pause(wait, signal)
      }
    }
  } catch (error) {
    if (signal.aborted) await stop(id, signal)
    throw error
  }
}
