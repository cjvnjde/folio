// Milliseconds of work before the page gets a turn.
const slice = 10

/**
 * Works through a long list without holding up the page: it can draw and take
 * input in between. Stops with an error when the signal is aborted.
 */
export async function inSlices<T>(items: Iterable<T>, work: (item: T) => void, signal?: AbortSignal) {
  signal?.throwIfAborted()
  let end = performance.now() + slice
  for (const item of items) {
    if (performance.now() >= end) {
      await new Promise((resolve) => setTimeout(resolve))
      signal?.throwIfAborted()
      end = performance.now() + slice
    }
    work(item)
  }
}
