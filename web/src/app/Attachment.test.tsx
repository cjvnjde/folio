// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import type { VoiceNotes } from '../voice/voiceNotes'
import { Attachment } from './Attachment'

// jsdom plays nothing.
Object.assign(HTMLMediaElement.prototype, { load() {}, pause() {} })

const file: Entry = {
  id: 'maps',
  path: 'Trips/assets/maps.zip',
  kind: 'asset',
  revision: 1,
  size: 2048,
  hash: 'a',
}

async function open(assetURL: Vault['assetURL'], first = file) {
  const vault = { assetURL } as unknown as Vault
  const page = (entry: Entry) => (
    <Attachment
      entry={entry}
      vault={vault}
      voice={{} as VoiceNotes}
      dark={false}
      vimMode={false}
      assets=""
      onSave={() => {}}
      onLink={() => {}}
    />
  )
  const { host, rerender } = render(page(first))
  await act(async () => {})
  return {
    host,
    update: async (entry: Entry) => {
      rerender(page(entry))
      await act(async () => {})
    },
  }
}

it('says once what the file is, with one way to download it', async () => {
  const { host } = await open(async (id) => '/api/assets/' + id)
  expect(host.querySelector('.fr-actions')!.textContent).toBe('maps.zip · 2.0 KBDownload')
  expect(host.textContent).toBe('maps.zip · 2.0 KBDownload')
})

it('says why a file is not there', async () => {
  const { host } = await open(vi.fn().mockRejectedValue(new Error('This file is not on this device yet')))
  expect(host.textContent).toContain('This file is not on this device yet')
  expect(host.textContent).toContain('maps.zip')
})

it('goes on playing a new video when the server has it', async () => {
  const upload = { ...file, path: 'Trips/assets/lake.mp4', revision: 0, hash: '', size: 0 }
  const { host, update } = await open(async (id) => '/api/assets/' + id, upload)
  const video = host.querySelector('video')
  expect(video).not.toBeNull()
  await update({ ...upload, revision: 1, hash: 'a', size: 2048 })
  expect(host.querySelector('video')).toBe(video)
  expect(host.querySelector('.fr-filename')!.textContent).toBe('lake.mp4 · 2.0 KB')
})
