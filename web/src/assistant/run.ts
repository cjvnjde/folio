import dayjs from 'dayjs'
import { runEvents, startRun, statusOf, stopRun, type RunEvent, type RunRequest } from '../api'
import { sha256 } from '../lib/sha256'

/** Sends a prompt to the server and follows its answer. Gives the last event. */
export async function run(
  prompt: Omit<RunRequest, 'hash' | 'now'>,
  signal: AbortSignal,
  update?: (value: { stream: string; progress: string }) => void,
): Promise<RunEvent> {
  const hash = await sha256(prompt.text)
  signal.throwIfAborted()
  // The server names a run after its request.
  let id = prompt.requestId
  let running = false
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
            update?.({ stream: '', progress: event.progress })
          }
          if (event.delta) {
            reply += event.delta
            // Coalesce fast provider chunks and reconnect bursts before
            // re-rendering an increasingly long Markdown answer.
            preview ??= window.setTimeout(() => {
              preview = undefined
              update?.({ stream: reply, progress: '' })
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
