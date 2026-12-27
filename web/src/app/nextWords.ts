import { statusOf, suggestWords } from '../api'
import type { EditorProps } from '../editor/types'
import { errorMessage } from '../lib/errors'
import { notify } from '../ui/Toasts'

// The model that the owner knows not to work.
let told = ''

/** Asks the model that is chosen for them for the next words in a note. */
export const nextWordsFor =
  (model: string, title: () => string): NonNullable<EditorProps['nextWords']> =>
  async (before, after, signal) => {
    try {
      const words = await suggestWords({ title: title().slice(0, 200), before, after }, signal)
      told = ''
      return words
    } catch (error) {
      // Without a connection there is no status, and nothing to repair.
      if (!signal.aborted && statusOf(error) && told !== model) {
        told = model
        notify(`No suggested words. ${errorMessage(error)}`)
      }
      throw error
    }
  }
