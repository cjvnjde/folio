/** What to tell a person about something that was thrown. */
export const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))
