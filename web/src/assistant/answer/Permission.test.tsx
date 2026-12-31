// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { ChatMessage } from '../../api'
import { render } from '../../ui/testingDom'
import { Activity } from './Messages'
import { workspace } from '../testing'

it('asks the owner before a server may change something, without taking the focus', async () => {
  const { doc, options } = workspace()
  const answer = vi.fn()
  const sent = '{\n  "title": "<b>Paint</b>"\n}'
  const chat = (error?: string) => {
    const question = { id: 'c1', server: 'Tracker', tool: 'create_issue', arguments: sent, error, answer }
    const user: ChatMessage = { id: 'q', author: 'user', text: 'Go', at: '' }
    const pending = { user, controller: new AbortController(), ai: true, question }
    return <Activity {...{ pending, doc, options }} />
  }
  const { host, button, update } = await render(chat())
  expect(host.querySelector('.ai-permission-title')!.textContent).toBe('Allow Tracker to run create_issue?')
  expect(host.querySelector('pre')!.textContent).toBe(sent)
  expect(document.activeElement).toBe(document.body)

  await act(async () => button('Allow').click())
  expect(answer.mock.calls).toEqual([[true]])
  // One answer is enough, unless it did not get through.
  expect(button('Don’t allow').disabled).toBe(true)
  await update(chat('Offline.'))
  await act(async () => button('Don’t allow').click())
  expect(answer.mock.lastCall).toEqual([false])
})
