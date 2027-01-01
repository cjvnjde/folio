import { readState } from '../../sync/appState'
import { useAppState } from '../../sync/useAppState'

/** How long a seen chat must stay closed before reopening starts a new chat. */
export const FRESH_CHAT_DELAY_MS = 5_000

/** Whether opening a note or reopening its chat starts a new chat, on all devices. */
export const freshChatKey = (note = '') => `freshChat:${note}`

/** Whether this note starts a fresh chat when opened. */
export const isFreshChat = (note: string) => !!note && readState(freshChatKey(note)) === true

/** Reads and toggles fresh-chat mode for a note, synced across devices. */
export function useFreshChat(note = '') {
  return useAppState(freshChatKey(note), (kept) => kept === true)
}
