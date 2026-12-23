import { lazy } from 'react'

// Any component, whatever its props are: what React.lazy takes.
type AnyComponent = Awaited<ReturnType<Parameters<typeof lazy>[0]>>['default']

/** The code for a part of the app did not download. */
export class LoadError extends Error {
  constructor(cause: unknown) {
    super('Couldn’t load this part of Folio. Check your connection and reload.', { cause })
    this.name = 'LoadError'
  }
}

/**
 * A component whose code downloads when it is first shown. A page can stay open
 * longer than its release, and the next release no longer has the file it asks
 * for. So show the component in a Suspense that is inside an ErrorBoundary.
 */
export function lazyPart<Part extends AnyComponent>(load: () => Promise<Part>) {
  return lazy(async () => {
    try {
      return { default: await load() }
    } catch (error) {
      throw new LoadError(error)
    }
  })
}
