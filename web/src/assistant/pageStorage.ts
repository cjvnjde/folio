import type { Conversation } from '../api'
import type { Session } from '../session/session'
import { getPrivate, putPrivate } from '../sync/storage'
import type { StoredDrafts } from './drafts'

/**
 * What a trusted device keeps about the assistant on a page, under
 * "<name>:<note ID>". Deleting a note for good deletes these too, so a new name
 * also has to go to Repository.accept in sync/storage.ts.
 */
export interface PagePrivates {
  drafts: StoredDrafts
  chat: Conversation[]
  'chat-icons': Record<string, string | File>
}

export function readPrivate<Name extends keyof PagePrivates>(session: Session, name: Name, id: string) {
  return getPrivate<PagePrivates[Name]>(session, `${name}:${id}`)
}

export function writePrivate<Name extends keyof PagePrivates>(
  session: Session,
  name: Name,
  id: string,
  value: PagePrivates[Name],
) {
  return putPrivate(session, `${name}:${id}`, value)
}
