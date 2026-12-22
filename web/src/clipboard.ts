// Copy text from anywhere in the app. False when the browser didn't allow it.
export async function copyText(text: string, onError: (message: string) => void) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    onError('Could not copy. Allow clipboard access and try again.')
    return false
  }
}
