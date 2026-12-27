/** What to tell a person about something that was thrown. */
export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Tells a person why something failed. It still fails for the code that waits for it. */
export const telling = <T>(task: Promise<T>, tell: (message: string) => void) =>
  task.catch((error: unknown) => {
    tell(errorMessage(error))
    throw error
  })

/** Whether the browser had no room for what was to be stored. */
export const outOfSpace = (error: unknown) =>
  error instanceof DOMException && error.name === 'QuotaExceededError'
