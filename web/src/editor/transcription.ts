import type { Entry } from '../api'
import type { VoiceNotes } from '../voice/voiceNotes'
import { action, copyButton, iconButton } from './blockTools'

/**
 * What happens with the words of a recording, in a line below its player: nothing in
 * the note's text says so. In a note, a button asks for the words.
 */
export function transcription(
  content: HTMLElement,
  actions: HTMLElement,
  entry: Entry,
  voice: VoiceNotes,
  signal: AbortSignal,
  note?: string,
) {
  const ask = action('Transcribe', () => voice.transcribe(entry.id, note!))
  const line = document.createElement('span')
  line.className = 'fr-transcription'
  line.setAttribute('role', 'status')
  let shown = ''
  const draw = () => {
    const now = voice.transcription(entry.id)
    if (note && voice.transcribes && !now) actions.append(ask)
    else ask.remove()
    // The same state keeps its buttons, and what a screen reader has said.
    const state = JSON.stringify(now)
    if (state === shown) return
    shown = state
    if (!now) return line.remove()
    const text = document.createElement('span')
    const cancel = (label: string) => iconButton(label, 'close', () => voice.dismiss(entry.id))
    const { progress = 0, error = '', words = '' } = now
    if (now.state === 'running') {
      const part = progress > 0 && progress < 1 ? ` ${Math.round(progress * 100)}%` : ''
      text.textContent = `Transcribing…${part}`
      line.replaceChildren(text, cancel('Stop'))
    } else if (now.state === 'waiting') {
      text.textContent = now.offline ? 'The text follows with a connection' : 'Waiting to be transcribed'
      line.replaceChildren(text, cancel('Don’t transcribe'))
    } else if (now.state === 'failed') {
      text.textContent = error
      const again = action('Try again', () => voice.transcribe(entry.id, note!))
      line.replaceChildren(text, ...(note ? [again] : []), cancel('Dismiss'))
    } else {
      text.textContent = 'The text has no place in a note'
      const failed = (message: string) => void (text.textContent = message)
      line.replaceChildren(
        text,
        copyButton('text', () => words, failed),
        cancel('Dismiss'),
      )
    }
    line.classList.toggle('is-running', now.state === 'running')
    if (!line.isConnected) content.after(line)
  }
  draw()
  signal.addEventListener('abort', voice.subscribe(draw), { once: true })
}
