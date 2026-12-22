import dayjs from 'dayjs'
import { api } from '../api'
import type { AssistantEvent, ChatAttachments, Passage, Range } from '../types'

interface Request extends ChatAttachments {
  documentId: string
  baseRevision: number
  text: string
  model?: string
  reasoningEffort?: string
  prompt: string
  theme: 'light' | 'dark'
  passages?: Passage[]
  selection?: Range
  threadId?: string
  conversationId?: string
}
async function digest(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function run(
  request: Request,
  signal: AbortSignal,
  update?: (value: { stream: string; progress: string }) => void,
): Promise<AssistantEvent> {
  const requestId = crypto.randomUUID()
  const hash = await digest(request.text)
  signal.throwIfAborted()
  let path = `/api/ai/runs/${requestId}`
  let running = false
  try {
    const { id } = await api<{ id: string }>('/api/ai/runs', {
      method: 'POST',
      signal,
      // The date and time zone of this device, for "today" and for templates.
      body: JSON.stringify({ ...request, requestId, hash, now: dayjs().format() }),
    })
    path = `/api/ai/runs/${encodeURIComponent(id)}`
    running = true
    signal.throwIfAborted()
    // The workspace targets ES2023, before Promise.withResolvers.
    return await new Promise<AssistantEvent>((resolve, reject) => {
      const stream = new EventSource(`${path}/events`)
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
          const event: AssistantEvent = JSON.parse(message.data)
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
            resolve({ ...event, requestId, reply: event.reply ?? reply })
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
        await api(path, { method: 'DELETE', signal: AbortSignal.timeout(4000) })
      } catch (reason) {
        const missing = reason instanceof Error && 'status' in reason && reason.status === 404
        if (signal.aborted && !missing) {
          throw new Error('Stopped locally. Could not confirm cancellation with the server.')
        }
      }
    }
    throw error
  }
}
