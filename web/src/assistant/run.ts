import dayjs from 'dayjs'
import {
  allowCall,
  answerCanvas,
  runEvents,
  startRun,
  statusOf,
  stopRun,
  type CanvasCall,
  type CanvasResult,
  type Compacted,
  type RunEvent,
  type RunRequest,
  type ServerQuestion,
} from '../api'
import { errorMessage } from '../lib/errors'
import { sha256 } from '../lib/sha256'
import type { Question } from './Permission'

interface Watch {
  /** How far the run is. It is not called any more once the run has ended. */
  update?: (value: { stream: string; progress: string; question?: Question }) => void
  /** Looks at a canvas for the assistant. */
  look?: (call: CanvasCall) => Promise<CanvasResult>
  /** The chat got too long, and its older messages have a summary now. */
  compacted?: (value: Compacted) => void
}

/** Sends a prompt to the server and follows its answer. Gives the last event. */
export async function run(
  prompt: Omit<RunRequest, 'hash' | 'now'>,
  signal: AbortSignal,
  { update: tell, look, compacted }: Watch = {},
): Promise<RunEvent> {
  const hash = await sha256(prompt.text)
  signal.throwIfAborted()
  // The server names a run after its request.
  let id = prompt.requestId
  let running = false
  // An answer to a question can fail long after the run has ended. Nobody shows it then.
  let ended = false
  const update: NonNullable<Watch['update']> = (value) => {
    if (!ended) tell?.(value)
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
      question: { ...question, error, answer: (allow) => void answer(allow) },
    })
  }
  try {
    // The date and time zone of this device, for "today" and for templates.
    const started = await startRun({ ...prompt, hash, now: dayjs().format() }, signal)
    id = started.id
    running = true
    signal.throwIfAborted()
    // The workspace targets ES2023, before Promise.withResolvers.
    return await new Promise<RunEvent>((resolve, reject) => {
      const stream = runEvents(id)
      let disconnect: number | undefined
      let reply = ''
      let preview: number | undefined
      function cancelPreview() {
        window.clearTimeout(preview)
        preview = undefined
      }
      function close() {
        ended = true
        cancelPreview()
        window.clearTimeout(disconnect)
        stream.close()
        signal.removeEventListener('abort', stop)
      }
      function stop() {
        close()
        reject(signal.reason)
      }
      signal.addEventListener('abort', stop, { once: true })
      stream.onmessage = (message) => {
        try {
          const event: RunEvent = JSON.parse(message.data)
          if (event.done) running = false
          if (event.error) throw new Error(event.error)
          if (event.progress) {
            cancelPreview()
            reply = ''
            update({ stream: '', progress: event.progress })
          }
          if (event.compacted) compacted?.(event.compacted)
          if (event.canvas) void answer(event.canvas)
          if (event.ask) {
            cancelPreview()
            reply = ''
            permission(event.ask)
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
            close()
            resolve({ ...event, reply: event.reply ?? reply })
          }
        } catch (error) {
          close()
          reject(error)
        }
      }
      stream.onopen = () => {
        window.clearTimeout(disconnect)
        disconnect = undefined
      }
      stream.onerror = () => {
        // EventSource replays from the last event ID. Never repeat the POST.
        const fail = () => {
          close()
          reject(new Error('Lost the connection to the assistant.'))
        }
        if (stream.readyState === EventSource.CLOSED) fail()
        else if (!disconnect) {
          disconnect = window.setTimeout(fail, 15000)
        }
      }
    })
  } catch (error) {
    if (running || signal.aborted) {
      try {
        await stopRun(id, AbortSignal.timeout(4000))
      } catch (reason) {
        if (signal.aborted && statusOf(reason) !== 404) {
          throw new Error('Stopped locally. Could not confirm cancellation with the server.', {
            cause: reason,
          })
        }
      }
    }
    throw error
  }
}
