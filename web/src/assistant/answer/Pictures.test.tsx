// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { Activity as Did, ChatMessage, Entry } from '../../api'
import { saveFile } from '../../lib/saveFile'
import { render } from '../../ui/testingDom'
import { Did as DidList } from './Did'
import { Activity, Messages } from './Messages'
import { file, note, workspace } from '../testing'
import type { AssistantProps } from '../state/types'

vi.mock('../../lib/saveFile', () => ({ saveFile: vi.fn() }))

const fox = (fields: Partial<Entry> = {}) =>
  file('Trips/assets/Fox (2).png', { id: 'fox', kind: 'asset', ...fields })
const made: Did[] = [
  { kind: 'read', text: 'Read', path: 'Page.md' },
  {
    kind: 'picture',
    text: 'Made',
    path: 'Trips/assets/Fox (2).png',
    picture: { id: 'fox', width: 1200, height: 800 },
  },
]

function studio(entries: Entry[]) {
  const doc = note('hello', { path: 'Trips/Rome.md' })
  const { options, vault, editor } = workspace(doc, [doc, ...entries])
  vault.assetURL.mockResolvedValue('/files/fox')
  const addEmbed = vi.fn(() => true)
  Object.assign(editor, { addEmbed })
  const chat = (own?: Partial<AssistantProps['own']>) => {
    const message: ChatMessage = { id: 'a', author: 'ai', text: 'Here it is.', at: '', activity: made }
    return <Messages chat doc={doc} options={{ ...options, own } as AssistantProps} items={[message]} />
  }
  return { chat, options, addEmbed }
}

it('shows a picture below the answer, puts it into the note and downloads it', async () => {
  const { chat, options, addEmbed } = studio([fox()])
  const { host, button } = await render(chat())
  const answer = host.querySelector('.ai-markdown')!
  const picture = host.querySelector<HTMLElement>('.ai-picture')!
  expect(answer.nextElementSibling).toBe(picture)
  expect(picture.style.getPropertyValue('--ratio')).toBe('1.5')
  expect(picture.querySelector('img')).toMatchObject({ alt: 'Fox (2)' })
  expect(picture.querySelector('img')!.getAttribute('src')).toBe('/files/fox')

  await act(async () => button('Add to the note').click())
  expect(addEmbed).toHaveBeenCalledWith('![Fox (2)](assets/Fox%20%282%29.png)')
  expect(button('Added to the note')).toBeDefined()
  await act(async () => button('Download').click())
  expect(saveFile).toHaveBeenCalledWith('Fox (2).png', '/files/fox?download=1')
  expect(options.onError).not.toHaveBeenCalled()
})

it('offers no note to add it to in a chat without one', async () => {
  const { chat } = studio([fox()])
  const { button } = await render(chat({}))
  expect(button('Add to the note')).toBeUndefined()
  expect(button('Download')).toBeDefined()
})

it('says why a picture is missing, and shows it once there is a connection', async () => {
  const { chat, options } = studio([fox()])
  vi.mocked(options.vault.assetURL).mockRejectedValueOnce(new Error('Not on this device.'))
  options.vault.online = false
  const { host, update } = await render(chat())
  expect(host.querySelector('.ai-picture')!.textContent).toBe('Not on this device.')
  options.vault.online = true
  await update(chat())
  expect(host.querySelector('.ai-picture')!.textContent).toBe('')
  expect(host.querySelector('.ai-picture img')).not.toBeNull()
})

it('says that a picture was deleted', async () => {
  const { chat } = studio([fox({ deleted: true })])
  const { host } = await render(chat())
  expect(host.querySelector('.ai-picture')).toBeNull()
  expect(host.textContent).toContain('This picture was deleted.')
})

it('calls a missing picture deleted only once the server told what there is', async () => {
  const { chat, options } = studio([])
  options.vault.checked = false
  const { host, update } = await render(chat())
  expect(host.querySelector('.ai-picture')).not.toBeNull()
  expect(host.textContent).not.toContain('deleted')
  options.vault.checked = true
  await update(chat())
  expect(host.querySelector('.ai-picture')).toBeNull()
  expect(host.textContent).toContain('This picture was deleted.')
})

it('keeps the place of a picture whose file is still on its way', async () => {
  const user: ChatMessage = { id: 'q', author: 'user', text: 'A fox', at: '' }
  const running = (entries: Entry[]) => {
    const { options } = studio(entries)
    return (
      <Activity
        pending={{ user, controller: new AbortController(), ai: true, activity: made }}
        chat
        {...{ doc: options.vault.doc!, options }}
      />
    )
  }
  const { host, update } = await render(running([]))
  expect(host.querySelector('.ai-picture')).not.toBeNull()
  expect(host.querySelector('.ai-picture img')).toBeNull()
  await update(running([fox()]))
  expect(host.querySelector('.ai-picture img')).not.toBeNull()
})

it('does not link folders in activity rows or offer adding pictures to a deleted note', async () => {
  const folder = { id: 'f1', path: 'Projects', kind: 'folder' as const, revision: 1, size: 0, hash: 'h' }
  const { host } = await render(
    <DidList
      items={[{ kind: 'read', text: 'Listed', path: 'Projects' }]}
      label="Worked"
      entries={[folder]}
      open
      toggle={() => {}}
    />,
  )
  expect(host.querySelector('a')).toBeNull()
  expect(host.textContent).toContain('Projects')

  const { chat, options } = studio([fox()])
  options.vault.doc = { ...options.vault.doc!, deleted: true }
  const pic = await render(chat())
  expect(pic.host.querySelector('[aria-label="Add to the note"]')).toBeNull()
})
