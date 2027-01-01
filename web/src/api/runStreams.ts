// A browser has only six connections to a server without HTTP/2, and each answer that is on its
// way needs its events. So all of them share one connection.

/** The events of one run, as if it had an EventSource of its own. */
export interface RunStream {
  readyState: number
  onmessage: ((event: MessageEvent<string>) => void) | null
  onopen: ((event: Event) => void) | null
  onerror: ((event: Event) => void) | null
  close(): void
}

const retry = 1000

class Stream implements RunStream {
  readyState: number = EventSource.CONNECTING
  onmessage: RunStream['onmessage'] = null
  onopen: RunStream['onopen'] = null
  onerror: RunStream['onerror'] = null
  /** The ID of its last event: the attempt and a number. */
  private last = ''

  constructor(
    readonly id: string,
    readonly watching: boolean,
  ) {}

  get query() {
    return [this.watching ? 'watch' : 'run', this.last ? `${this.id},${this.last}` : this.id]
  }
  take(event: MessageEvent<string>) {
    if (this.readyState === EventSource.CLOSED) return
    const { lastEventId: id } = event
    if (id) {
      // While the connection is replaced, both can bring the same event.
      const at = (id: string) => [id.replace(/-\d+$/, ''), Number(id.match(/\d+$/)?.[0])] as const
      const [attempt, number] = at(id)
      const [before, seen] = at(this.last)
      if (attempt === before && number <= seen) return
      this.last = id
    }
    this.onmessage?.(event)
  }
  close() {
    this.readyState = EventSource.CLOSED
    streams.delete(this)
    if (!streams.size) disconnect()
  }
}

const streams = new Set<Stream>()
// The open one, and the one that takes its place as soon as it is open, too.
let sources: EventSource[] = []
let timer: number | undefined

function disconnect() {
  window.clearTimeout(timer)
  timer = undefined
  for (const source of sources) source.close()
  sources = []
}

/** Connects for the runs that are followed by now. What is connected stays until then. */
function connect() {
  timer = undefined
  const all = [...streams]
  const source = new EventSource(`/api/ai/events?${new URLSearchParams(all.map(({ query }) => query))}`)
  const isOpen = (one: EventSource) => one.readyState === EventSource.OPEN
  for (const one of sources) if (!isOpen(one)) one.close()
  sources = [...sources.filter(isOpen), source]
  for (const stream of all) source.addEventListener(stream.id, (event) => stream.take(event))
  source.onopen = (event) => {
    for (const one of sources) if (one !== source) one.close()
    sources = [source]
    for (const stream of all) {
      if (!streams.has(stream)) continue
      stream.readyState = EventSource.OPEN
      stream.onopen?.(event)
    }
  }
  source.onerror = (event) => {
    const { readyState } = source
    // It would ask for the same events again.
    source.close()
    const isLast = sources.at(-1) === source
    sources = sources.filter((one) => one !== source)
    if (!isLast) return
    const isRefused = readyState === EventSource.CLOSED
    if (!isRefused) timer ??= window.setTimeout(connect, retry)
    for (const stream of all) {
      if (!streams.has(stream)) continue
      stream.readyState = readyState
      if (isRefused) streams.delete(stream)
      stream.onerror?.(event)
    }
    if (!streams.size) disconnect()
  }
}

/**
 * The messages of a run as RunEvent JSON. After a lost connection, the stream continues where it
 * stopped. A page that can't make the changes of the run only watches it.
 */
export function runEvents(id: string, watching = false): RunStream {
  const stream = new Stream(id, watching)
  streams.add(stream)
  // Several can start together.
  timer ??= window.setTimeout(connect)
  return stream
}
