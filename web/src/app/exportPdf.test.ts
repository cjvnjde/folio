// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Document } from '../api'
import { saveFile } from '../lib/saveFile'
import { notePdf } from '../pdf/notePdf'
import type { Vault } from '../sync/types'
import { notify, offer } from '../ui/Toasts'
import { exportPdf } from './exportPdf'

vi.mock('../lib/saveFile', () => ({ saveFile: vi.fn() }))
vi.mock('../pdf/notePdf', () => ({ notePdf: vi.fn(async () => new Blob(['pdf'])) }))
vi.mock('../ui/Toasts', () => ({
  notify: vi.fn(),
  offer: vi.fn(),
  notifyWhile: (_: string, work: Promise<unknown>) => work,
}))

const doc = { id: 'a', path: 'Trips/🏔 Alpine escape.md' } as Document
const vault = {} as Vault
const share = vi.fn(async (_: ShareData) => {})
const failWith = (name: string) => share.mockRejectedValueOnce(new DOMException('', name))
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(navigator, { share, canShare: () => true })
})

it('saves the file with the title of the note as its name', async () => {
  await exportPdf(doc, vault, false)
  const [name, file] = vi.mocked(saveFile).mock.lastCall!
  expect([name, (file as File).type]).toEqual(['Alpine escape.pdf', 'application/pdf'])
  expect(share).not.toHaveBeenCalled()
})

it('gives the file to another app on a phone', async () => {
  await exportPdf(doc, vault, true)
  expect(share.mock.lastCall![0].files!.map(({ name }) => name)).toEqual(['Alpine escape.pdf'])
  expect(saveFile).not.toHaveBeenCalled()
})

it('saves the file on a phone that can not share it', async () => {
  Object.assign(navigator, { canShare: () => false })
  await exportPdf(doc, vault, true)
  expect(saveFile).toHaveBeenCalledOnce()
})

it('asks for another tap when the first one is too long ago', async () => {
  failWith('NotAllowedError')
  await exportPdf(doc, vault, true)
  await vi.waitFor(() => expect(offer).toHaveBeenCalled())
  const [title, name, again] = vi.mocked(offer).mock.lastCall!
  expect([title, name]).toEqual(['The PDF is ready.', 'Share'])
  again()
  expect(share).toHaveBeenCalledTimes(2)
})

it.each([
  ['AbortError', 0],
  ['DataError', 1],
])('saves the file only if sharing did not work: %s', async (name, saved) => {
  failWith(name)
  await exportPdf(doc, vault, true)
  await vi.waitFor(() => expect(saveFile).toHaveBeenCalledTimes(saved))
  expect(notify).not.toHaveBeenCalled()
  expect(offer).not.toHaveBeenCalled()
})

it('says what went wrong, and can start again', async () => {
  vi.mocked(notePdf).mockRejectedValueOnce(new Error('Could not make the PDF'))
  await exportPdf(doc, vault, false)
  expect(notify).toHaveBeenCalledWith('Could not make the PDF')
  await exportPdf(doc, vault, false)
  expect(saveFile).toHaveBeenCalledOnce()
})

it('makes one file at a time', async () => {
  await Promise.all([exportPdf(doc, vault, false), exportPdf(doc, vault, false)])
  expect(notePdf).toHaveBeenCalledOnce()
})
