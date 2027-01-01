import { changeEvents } from '../api'
import { inTurn } from './inTurn'

const named = ['canvas', 'tasks', 'chats', 'sizes', 'folds', 'state', 'open', 'error'] as const
/** What the server tells, and `open` and `error` about the connection itself. */
export type Told = 'message' | (typeof named)[number]

/** What the tab with the connection tells the others, and what a new one asks it. */
type Message = { told: Told; data?: string; to?: string } | { joined: string }

/**
 * Hears what the server tells about changes, through one connection for all tabs of this browser.
 * Without HTTP/2 a browser opens only six to a server. Each of these stays open, so with one for
 * every tab the seventh would wait for ever. One tab has it and passes on what it hears. When that
 * tab goes, or gives no sign of life, another one connects.
 */
export class ChangeStream {
  private readonly left = new AbortController()
  private readonly channel?: BroadcastChannel
  private source?: EventSource
  private readonly id = crypto.randomUUID()

  /** `ended` runs when the server refused the connection, and nobody asks for another one. */
  constructor(
    private readonly name: string,
    private readonly hear: (told: Told, data?: string) => void,
    ended: () => void,
  ) {
    const { signal } = this.left
    // Without locks the tabs can't agree on one of them.
    if (navigator.locks && typeof BroadcastChannel !== 'undefined') {
      const channel = (this.channel = new BroadcastChannel(name))
      channel.onmessage = ({ data }: MessageEvent<Message>) => this.receive(data)
      signal.addEventListener('abort', () => channel.close())
      this.pass({ joined: this.id })
    }
    void this.take()
      .catch(() => {})
      .then(() => {
        if (signal.aborted) return
        this.close()
        ended()
      })
  }

  close() {
    this.left.abort()
  }

  private pass(message: Message) {
    this.channel?.postMessage(message)
  }

  private receive(message: Message) {
    if ('told' in message) {
      if (!message.to || message.to === this.id) this.hear(message.told, message.data)
    } else if (this.source?.readyState === EventSource.OPEN) {
      // It can have missed something before it began to listen.
      this.pass({ told: 'open', to: message.joined })
    }
  }

  /** Waits for the connection and has it, until the server refuses it. */
  private async take() {
    const { signal } = this.left
    const alive = async () => {}
    let refused = false
    while (!refused && !signal.aborted)
      refused = await inTurn({ name: this.name, signal, alive }, (lost) =>
        this.connect(AbortSignal.any([signal, lost])),
      )
  }

  private connect(over: AbortSignal) {
    return new Promise<boolean>((done) => {
      // The page stopped while it took the turn of another tab.
      if (over.aborted) return done(false)
      const source = (this.source = changeEvents())
      const end = (refused: boolean) => {
        source.close()
        this.source = undefined
        done(refused)
      }
      over.addEventListener('abort', () => end(false), { once: true })
      const tell = (told: Told, data?: string) => {
        this.pass({ told, data })
        this.hear(told, data)
      }
      source.onmessage = () => tell('message')
      for (const told of named)
        source.addEventListener(told, (event: Event) => {
          tell(told, 'data' in event ? (event.data as string) : undefined)
          // The browser connects again by itself, except after an answer such as 502.
          if (told === 'error' && source.readyState === EventSource.CLOSED) end(true)
        })
    })
  }
}
