import { statusOf, type CanvasCall } from '../api'
import { retryDelay } from '../lib/retryDelay'
import { ChangeStream, type Told } from './changeStream'
import type { Look, News } from './types'

interface Pass {
  /** The same for all tabs that can share a connection. */
  name: string
  /** Exchanges everything with the server once. */
  run: () => Promise<void>
  /** Whether the server can be asked: online and signed in. */
  possible: () => boolean
  /** Tells whether another attempt can go better without the owner's help. */
  failed: (error: unknown) => boolean
  /** A pass began or ended. */
  changed: () => void
  /** An agent wants to see or change a canvas. */
  asked: (call: CanvasCall) => void
  /** Something that the vault doesn't have changed on the server, or it may have. */
  heard: (what: News) => void
  /** Another device changed how something looks, or it may have. The next pass can ask. */
  looksChanged: (what: Look) => void
  /** The owner did something in the app on another device, or on this one. */
  stateChanged: () => void
}

/**
 * Decides when to sync: soon after an edit, when the server reports a change,
 * and again after a failure. There is never more than one pass at a time.
 */
export class Scheduler {
  private flight?: Promise<void>
  private again = false
  private failures = 0
  private timer?: number
  private deadline?: number
  private later?: number
  private stream?: ChangeStream
  private active = false

  constructor(private readonly pass: Pass) {}

  get busy() {
    return !!this.flight
  }

  start() {
    this.active = true
    this.attempt()
  }

  stop() {
    this.active = false
    this.closeStream()
    this.clear()
  }

  private clear() {
    clearTimeout(this.timer)
    clearTimeout(this.deadline)
    clearTimeout(this.later)
    this.deadline = this.later = undefined
  }

  /** After an edit: once there is a break of a second, and after five in any case. */
  plan() {
    if (!this.active || !this.pass.possible()) return
    this.attemptIn(1000)
    this.deadline ??= setTimeout(this.attempt, 5000)
  }

  /**
   * After a change that sends a whole file each time, such as a line on a canvas: once
   * a minute, or together with something else.
   */
  planLater() {
    if (!this.active || !this.pass.possible()) return
    this.later ??= setTimeout(this.attempt, 60_000)
  }

  attempt = () => {
    // The status shows how it went.
    void this.sync().catch(() => {})
  }

  /** Ends once everything from before the call is exchanged. */
  sync = () => {
    this.clear()
    if (this.flight) {
      this.again = true
      return this.flight
    }
    this.flight = this.drain()
      .catch((error) => {
        if (statusOf(error) === 401) this.closeStream()
        const promising = this.pass.failed(error)
        if (this.active && promising && navigator.onLine) this.attemptIn(retryDelay(++this.failures))
        throw error
      })
      .finally(() => this.pass.changed())
    this.pass.changed()
    return this.flight
  }

  /** Hears about changes from other devices. Call it after every pass that worked. */
  listen() {
    // A pass can end after the stop, and nobody would close the stream then.
    if (!this.active || this.stream || typeof EventSource === 'undefined') return
    const stream = (this.stream = new ChangeStream(this.pass.name, this.hear, () => {
      // The next pass that works asks for another connection.
      if (this.stream === stream) this.stream = undefined
    }))
  }

  private hear = (told: Told, data?: string) => {
    const { pass } = this
    switch (told) {
      case 'canvas':
        return pass.asked(JSON.parse(data!))
      case 'tasks':
      case 'chats':
        return pass.heard(told)
      case 'state':
        // This happens with every click and needs no pass.
        return pass.stateChanged()
      case 'open':
        // Nobody told this page while the connection was lost, or before it listened to that of another tab.
        for (const what of ['tasks', 'chats'] as const) pass.heard(what)
        for (const what of ['sizes', 'folds', 'state'] as const) pass.looksChanged(what)
        return this.attemptIn(120)
      case 'error':
        // Every attempt to connect ends here while the server is away. A planned
        // retry has to keep its growing delay.
        if (!this.failures) this.attemptIn(120)
        return
      case 'sizes':
      case 'folds':
        pass.looksChanged(told)
        return this.attemptIn(120)
      case 'message':
        this.attemptIn(120)
    }
  }

  private closeStream() {
    this.stream?.close()
    this.stream = undefined
  }

  private attemptIn(delay: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(this.attempt, delay)
  }

  private async drain() {
    try {
      do {
        this.again = false
        await this.pass.run()
        this.failures = 0
      } while (this.again && this.active)
    } finally {
      // At once: whoever asks from here on needs a pass of their own.
      this.flight = undefined
    }
  }
}
