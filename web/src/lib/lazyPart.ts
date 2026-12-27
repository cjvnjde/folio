import { lazy } from 'react'

// Any component, whatever its props are: what React.lazy takes.
type AnyComponent = Awaited<ReturnType<Parameters<typeof lazy>[0]>>['default']

/** The code for a part of the app did not download. */
export class LoadError extends Error {
  constructor(cause: unknown) {
    super('Could not load this part of Folio. Check your connection and reload.', { cause })
    this.name = 'LoadError'
  }
}

/**
 * Waits for the code of a part, as in `await loadPart(import('./part'))`. If it did not download,
 * the error says so in words for a person. That of the browser names the address of a file.
 */
export const loadPart = <Part>(part: Promise<Part>) =>
  part.catch((error: unknown) => {
    throw new LoadError(error)
  })

// A promise answers a moment later, and React shows what stands in for the component until
// then. This one answers at once.
const settled = <Value>(value: Value) =>
  // oxlint-disable-next-line unicorn/no-thenable -- React.lazy takes anything with `then`.
  ({ then: (answer: (value: Value) => void) => answer(value) }) as unknown as Promise<Value>

/**
 * A component whose code downloads when it is first shown. A page can stay open
 * longer than its release, and the next release no longer has the file it asks
 * for. So show the component in a Suspense that is inside an ErrorBoundary. If the
 * code is here already, `load` can give the component itself.
 */
export function lazyPart<Part extends AnyComponent>(load: () => Part | Promise<Part>) {
  return lazy(() => {
    const part = load()
    if (!(part instanceof Promise)) return settled({ default: part })
    return loadPart(part).then((part) => ({ default: part }))
  })
}
