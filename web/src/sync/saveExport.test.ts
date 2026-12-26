// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { saveFile } from '../lib/saveFile'
import { saveExport } from './saveExport'
import { Repository } from './storage'
import { edit, session } from './testing'

vi.mock('../lib/saveFile')

afterEach(() => {
  vi.restoreAllMocks()
})

it('exports the rest when the bytes of one attachment are missing and those of another unreadable', async () => {
  const repo = new Repository()
  await repo.start(session('export', false))
  await repo.append(edit)
  for (const name of ['good', 'missing', 'broken'])
    await repo.append(
      { ...edit, opId: name, entityId: name, kind: 'asset', path: `${name}.png`, text: undefined },
      new Blob([name]),
    )
  const read = repo.blob.bind(repo)
  vi.spyOn(repo, 'blob').mockImplementation(async (id) => {
    // Safari can keep the entry of a blob whose file it has lost.
    if (id === 'broken') return { hash: '', blob: {} as Blob }
    return id === 'missing' ? undefined : read(id)
  })

  await saveExport(repo, await repo.snapshot())
  const [name, file] = vi.mocked(saveFile).mock.calls[0]
  expect(name).toMatch(/^folio-pending-.*\.json$/)
  const content = JSON.parse(await (file as Blob).text())
  expect(content.operations).toHaveLength(4)
  expect(content.operations[0].text).toBe('one')
  expect(content.blobs).toEqual({ good: expect.stringContaining(btoa('good')) })
  expect(content.missing).toEqual(['missing.png', 'broken.png'])
})
