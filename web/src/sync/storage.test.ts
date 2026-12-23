import 'fake-indexeddb/auto'
import { forceCloseDatabase } from 'fake-indexeddb'
import { expect, it, vi } from 'vitest'
import { getPrivate, putPrivate, Repository } from './storage'
import { edit, session } from './testing'

it('keeps saving after the browser drops the database connection', async () => {
  const s = session('dropped')
  const repo = new Repository()
  await repo.start(s)
  await repo.append(edit)
  await putPrivate(s, 'chat', 'kept')
  // iOS does this to a page in the background, which only gets an event.
  const transactions = vi.spyOn(IDBDatabase.prototype, 'transaction')
  await repo.snapshot()
  const [connection] = transactions.mock.contexts
  transactions.mockRestore()
  forceCloseDatabase(connection as never)
  await repo.append({ ...edit, opId: 'op-2' })
  expect((await repo.snapshot()).pending.map((op) => op.opId)).toEqual(['op-1', 'op-2'])
  expect(await getPrivate(s, 'chat')).toBe('kept')
})
