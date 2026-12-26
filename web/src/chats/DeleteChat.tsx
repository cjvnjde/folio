import type { ChatInfo } from '../api'
import { ConfirmDelete } from '../ui/ConfirmDelete'

/** Asks before a chat is deleted for good. */
export function DeleteChat({
  chat,
  remove,
  close,
}: {
  chat: ChatInfo
  remove: (chat: ChatInfo) => Promise<void>
  close: () => void
}) {
  return (
    <ConfirmDelete title="Delete this chat?" remove={() => remove(chat)} close={close}>
      “{chat.title}” is deleted for good. What it changed in your notes stays.
    </ConfirmDelete>
  )
}
