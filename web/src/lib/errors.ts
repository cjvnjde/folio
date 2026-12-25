/** What to tell a person about something that was thrown. */
export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Whether the browser had no room for what was to be stored. */
export const outOfSpace = (error: unknown) =>
  error instanceof DOMException && error.name === 'QuotaExceededError'
