import type { Conversation } from '../api'
import type { Session } from '../session/session'
import { getPrivate, putPrivate, type NotePrivate } from '../sync/storage'
import type { StoredDrafts } from './drafts'

/** What a trusted device keeps about the assistant on a page. A new name also goes to notePrivates. */
export interface PagePrivates extends Record<NotePrivate, unknown> {
  drafts: StoredDrafts
  chat: Conversation[]
  'chat-icons': Record<string, string | File>
}

export function readPrivate<Name extends NotePrivate>(session: Session, name: Name, id: string) {
  return getPrivate<PagePrivates[Name]>(session, `${name}:${id}`)
}

export function writePrivate<Name extends NotePrivate>(
  session: Session,
  name: Name,
  id: string,
  value: PagePrivates[Name] | undefined,
) {
  return putPrivate(session, `${name}:${id}`, value)
}
