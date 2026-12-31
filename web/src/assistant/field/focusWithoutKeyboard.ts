import { takeFocus } from '../../ui/takeFocus'
import { keyboardClosed } from '../../ui/typing'

/**
 * Goes to the prompt. A phone gets its keyboard only for who wants to type, so there the chat
 * itself takes the focus. It would close without it.
 */
export function focusWithoutKeyboard(input: HTMLElement | null) {
  if (keyboardClosed()) takeFocus(input?.closest<HTMLElement>('.ai-composer'))
  else input?.focus({ preventScroll: true })
}
