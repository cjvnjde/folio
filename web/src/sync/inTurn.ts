// How long a tab may take to answer. A big vault can keep it busy for seconds.
const patience = 5000

interface Turn {
  /** What the tabs take turns at. */
  name: string
  /** Aborts when the page stops waiting. */
  signal: AbortSignal
  /** Ends once this tab has shown that it can go on with the work. */
  alive: () => Promise<unknown>
  /** With `false` the work is left out while another tab is at it. */
  wait?: boolean
}

/** `lost` aborts when another tab took the turn, because this one gave no sign of life. */
type Work<T> = (lost: AbortSignal) => Promise<T>

type Message = 'ask' | 'here'
const line = (name: string) => new BroadcastChannel(name + ':turn')

/** Does the work, and answers the tabs that wait for its end. */
async function answering<T>({ name, alive }: Turn, work: () => Promise<T>) {
  const channel = line(name)
  const here = () => channel.postMessage('here' satisfies Message)
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data === 'ask')
      alive()
        .then(here)
        .catch(() => {})
  }
  // They may have asked the tab before this one.
  here()
  try {
    return await work()
  } finally {
    channel.close()
  }
}

/** Asks the tab at work again and again whether it is still there. Returns what ends that. */
function watch(name: string, here: () => void, silent: () => void) {
  const channel = line(name)
  let timer: number | undefined
  const ask = () => {
    channel.postMessage('ask' satisfies Message)
    timer = setTimeout(silent, patience)
  }
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data !== 'here') return
    clearTimeout(timer)
    timer = setTimeout(ask, patience)
    here()
  }
  ask()
  return () => {
    clearTimeout(timer)
    channel.close()
  }
}

/**
 * Does the work in one tab at a time.
 *
 * A tab in the background can keep its lock without ever getting to the end: the browser
 * freezes it, or lets its scripts run but not its storage, as Safari does on a phone. So
 * one that gives no sign of life loses its turn. When somebody looks at it again it goes
 * on with its work beside the others, so the work must stay correct without the lock.
 */
export function inTurn<T>(turn: Turn & { wait?: true }, work: Work<T>): Promise<T>
export function inTurn<T>(turn: Turn & { wait: false }, work: Work<T>): Promise<T | undefined>
export async function inTurn<T>(turn: Turn, work: Work<T>) {
  const lost = new AbortController()
  if (!navigator.locks) return work(lost.signal)
  const { name, signal, alive, wait = true } = turn
  // A tab that can't do the work now must not get in the way of one that can.
  await alive()
  let running: Promise<T> | undefined
  let silent = false
  const enough = new AbortController()
  const stop = watch(
    name,
    () => {
      if (!wait) enough.abort()
    },
    () => {
      silent = true
      enough.abort()
    },
  )
  const hold = (options: LockOptions) =>
    navigator.locks
      .request(name, options, () => {
        stop()
        return (running = answering(turn, () => work(lost.signal)))
      })
      .catch((error) => {
        // Work that began ends in its own way, also when another tab took the lock.
        if (!running) throw error
        lost.abort()
      })
  try {
    await hold({ signal: AbortSignal.any([signal, enough.signal]) }).catch((error) => {
      if (signal.aborted || !enough.signal.aborted) throw error
    })
    if (!running && silent) await hold({ steal: true })
  } finally {
    stop()
  }
  return running
}
