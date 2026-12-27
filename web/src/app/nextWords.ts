import { statusOf, suggestWords } from '../api'
import type { EditorProps } from '../editor/types'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'

// The owner knows already that it does not work.
let told = false

/** Asks the model for the next words in a note. */
export const nextWordsFor =
  (title: () => string): NonNullable<EditorProps['nextWords']> =>
  async (before, after, signal) => {
    try {
      const words = await suggestWords({ title: title().slice(0, 200), before, after }, signal)
      told = false
      return words
    } catch (error) {
      // Without a connection there is no status, and nothing to repair.
      if (!signal.aborted && statusOf(error) && !told) {
        told = true
        notify(`No suggested words. ${errorMessage(error)}`)
      }
      throw error
    }
  }
