// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import type { VoiceNotes } from '../voice/voiceNotes'
import { Attachment } from './Attachment'

const file: Entry = {
  id: 'maps',
  path: 'Trips/assets/maps.zip',
  kind: 'asset',
  revision: 1,
  size: 2048,
  hash: 'a',
}

async function open(assetURL: Vault['assetURL']) {
  const { host } = render(
    <Attachment
      entry={file}
      vault={{ assetURL } as unknown as Vault}
      voice={{} as VoiceNotes}
      dark={false}
      vimMode={false}
      onSave={() => {}}
    />,
  )
  await act(async () => {})
  return host
}

it('says once what the file is, with one way to download it', async () => {
  const host = await open(async (id) => '/api/assets/' + id)
  expect(host.querySelector('.fr-actions')!.textContent).toBe('maps.zip · 2.0 KBDownload')
  expect(host.textContent).toBe('maps.zip · 2.0 KBDownload')
})

it('says why a file is not there', async () => {
  const host = await open(vi.fn().mockRejectedValue(new Error('This file is not on this device yet')))
  expect(host.textContent).toContain('This file is not on this device yet')
  expect(host.textContent).toContain('maps.zip')
})
