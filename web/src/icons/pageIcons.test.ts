import { expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { iconFolder, iconPath, join, ownIconFolder } from '../vault/paths'
import { changeIcon, iconPicture, placeIcon } from './pageIcons'

const asset = (id: string, path: string): Entry => ({
  id,
  path,
  kind: 'asset',
  revision: 1,
  size: 1,
  hash: '',
})
const note: Entry = { ...asset('n', 'Trips/🏖️ Porto.md'), kind: 'note' }

// A vault with these files, which gives an upload a free name.
function setup(...entries: Entry[]) {
  const files = new Map(entries.map((entry) => [entry.id, entry]))
  const at = (path: string) => [...files.values()].find((entry) => entry.path === path)
  const vault = {
    at,
    get entries() {
      return [...files.values()]
    },
    trash: vi.fn(async (id: string) => void files.delete(id)),
    move: vi.fn(async (id: string, path: string) => {
      expect(at(path)).toBeUndefined()
      files.set(id, { ...files.get(id)!, path })
    }),
    upload: vi.fn(async (file: File, folder: string) => {
      const path = join(folder, file.name)
      const entry = asset('upload', at(path) ? path.replace('.png', '-2.png') : path)
      files.set(entry.id, entry)
      return entry
    }),
  }
  return { vault, files }
}

it('puts a picture in the place of the one before, which stays one of the owner', async () => {
  const old = { ...asset('old', iconPath('n')), hash: 'a' }
  const { vault } = setup(note, old)
  await changeIcon(vault, 'n', btoa('\x89PNG'))
  expect(vault.entries.slice(1)).toEqual([
    { ...old, path: join(ownIconFolder, 'Porto.png') },
    asset('upload', iconPath('n')),
  ])
  const [file, folder] = vault.upload.mock.calls[0]
  expect([file.name, file.type, file.size, folder]).toEqual(['n.png', 'image/png', 4, iconFolder])
})

it('moves nothing when a note has no picture yet, or gets the same one', async () => {
  const { vault, files } = setup()
  await changeIcon(vault, 'n', btoa('one'))
  await placeIcon(vault, 'n', files.get('upload'))
  expect(vault.move).not.toHaveBeenCalled()
  expect(vault.trash).not.toHaveBeenCalled()
})

it('takes the picture away, and keeps it once', async () => {
  const same = { hash: 'a' }
  const { vault, files } = setup(
    note,
    { ...asset('old', iconPath('n')), ...same },
    { ...asset('other', iconPath('o')), ...same },
  )
  await changeIcon(vault, 'n')
  await changeIcon(vault, 'n')
  // Another file has the same picture.
  expect([...files.keys()]).toEqual(['n', 'other'])
  expect(vault.trash).toHaveBeenCalledOnce()
})

it('finds the picture of a note', () => {
  const picture = asset('p', iconPath('n'))
  expect(iconPicture([note, picture], note)).toBe(picture)
  expect(iconPicture([note, { ...picture, deleted: true }], note)).toBeUndefined()
  expect(iconPicture([picture], picture)).toBeUndefined()
})
