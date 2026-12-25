import 'fake-indexeddb/auto'
import { expect, it } from 'vitest'
import { clearDevice } from '../sync/device'
import { getPrivate, putPrivate } from '../sync/storage'
import { session } from '../sync/testing'
import { placeIn } from './placing'
import { keepTakes, Takes, type Take } from './takes'

const take = (id: string): Take => ({
  id,
  note: 'n',
  place: placeIn('', 0),
  name: 'Recording',
  type: 'audio/mp4',
})
const bytes = (text: string) => new TextEncoder().encode(text).buffer

it('puts the sound together in the order it came in', async () => {
  const takes = new Takes(session('order'))
  await takes.keep(take('one'))
  for (const i of [10, 2, 9, 0, 1]) await takes.append('one', i, bytes(`${i} `))
  await takes.append('two', 3, bytes('other'))
  const sound = await takes.sound(take('one'))
  expect(await sound.text()).toBe('0 1 2 9 10 ')
  expect(sound.type).toBe('audio/mp4')
})

it('finds what broke off, but not what another tab is recording', async () => {
  const s = session('left')
  await putPrivate(s, 'chat', 'kept')
  const here = new Takes(s)
  await here.keep(take('mine'))
  await here.append('mine', 0, bytes('sound'))
  const other = new Takes(s)
  expect(await other.left()).toEqual([])
  // The browser drops the locks of a page that is gone.
  await here.keep({ ...take('gone'), discarded: true })
  await here.forget('mine')
  expect(await other.left()).toEqual([])
  expect(await getPrivate(s, 'chat')).toBe('kept')
})

it('gives back a recording of an earlier page, and drops a discarded one', async () => {
  const s = session('earlier')
  await putPrivate(s, 'take:old', take('old'))
  await putPrivate(s, 'sound:old:00000000', bytes('sound'))
  await putPrivate(s, 'take:bad', { ...take('bad'), discarded: true })
  await putPrivate(s, 'sound:bad:00000000', bytes('sound'))
  const takes = new Takes(s)
  expect(await takes.left()).toEqual([take('old')])
  expect(await getPrivate(s, 'take:bad')).toBeUndefined()
  expect(await getPrivate(s, 'sound:bad:00000000')).toBeUndefined()
  // It is taken over now.
  expect(await takes.left()).toEqual([])
  await takes.forget('old')
  expect(await new Takes(s).left()).toEqual([])
})

it('leaves nothing on a device that is not trusted', async () => {
  const s = session('guest', false)
  const takes = new Takes(s)
  await takes.keep(take('one'))
  await takes.append('one', 0, bytes('sound'))
  expect(await (await takes.sound(take('one'))).text()).toBe('sound')
  expect((await indexedDB.databases()).map(({ name }) => name).join()).not.toContain('guest')
  await takes.forget('one')
  expect((await takes.sound(take('one'))).size).toBe(0)
})

it('knows of a recording that is not a file yet, also of another tab, but not of one that was thrown away', async () => {
  const s = session('unsaved')
  const here = new Takes(s)
  expect(await here.unsaved()).toBe(false)
  await here.keep({ ...take('gone'), discarded: true })
  expect(await here.unsaved()).toBe(false)
  await here.keep(take('mine'))
  expect(await new Takes(s).unsaved()).toBe(true)
  await here.forget('mine')
  expect(await new Takes(s).unsaved()).toBe(false)
})

it('keeps a recording of an earlier sign-in when the owner does not stay signed in', async () => {
  const s = session('earlier sign-in')
  const takes = new Takes(s)
  await takes.keep(take('old'))
  await takes.append('old', 0, bytes('sound'))
  const guest = session('earlier sign-in', false)
  await expect(clearDevice(guest, keepTakes)).rejects.toThrow('a recording that is not saved yet')
  expect(await (await takes.sound(take('old'))).text()).toBe('sound')
  await takes.forget('old')
  await clearDevice(guest, keepTakes)
})
