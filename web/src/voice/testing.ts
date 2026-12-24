import { vi } from 'vitest'

/** The microphone of a test. `vi.mock('./recorder')` with this module puts it in place. */
export const microphone = {
  recorder: undefined as unknown as Recorder,
  /** Why it can't be used. */
  refusal: undefined as Error | undefined,
  /** The answer that the browser waits for. */
  permission: undefined as Promise<void> | undefined,
}

type Append = (id: string, index: number, chunk: ArrayBuffer) => Promise<void>

/** Records what a test gives it. */
export class Recorder {
  phase = 'starting'
  type = 'audio/mp4'
  silent = false
  private index = 0
  constructor(
    private readonly id: string,
    private readonly store: { append: Append },
    _: number,
    private readonly events: { changed: () => void; ended: (reason?: string) => void },
  ) {
    microphone.recorder = this
  }
  async start() {
    await microphone.permission
    if (microphone.refusal) throw microphone.refusal
    this.phase = 'recording'
    this.events.changed()
  }
  give = (text: string) => this.store.append(this.id, this.index++, new TextEncoder().encode(text).buffer)
  seconds = () => this.index
  level = () => 0.5
  stop(reason?: string) {
    const { phase } = this
    this.phase = 'ended'
    if (phase === 'recording') queueMicrotask(() => this.events.ended(reason))
  }
}
export const otherRecording = 'Another one.'
export const microphoneBusy = vi.fn(() => false)
export const recordingType = () => 'audio/mp4'
