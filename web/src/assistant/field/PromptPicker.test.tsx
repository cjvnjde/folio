// @vitest-environment jsdom
import { AtSign } from 'lucide-react'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render } from '../../ui/testingDom'
import { PromptPicker } from './PromptPicker'
import { usePromptPicker } from './usePromptPicker'

const watchers = vi.hoisted(() => {
  const open: { onclose?: () => void; destroy: () => void }[] = []
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android')
  vi.stubGlobal(
    'CloseWatcher',
    class {
      constructor() {
        open.push(this)
      }
      destroy() {
        open.splice(open.indexOf(this), 1)
      }
    },
  )
  return open
})

it('closes with the back button of Android, and leaves that button to others afterwards', async () => {
  const focus = vi.fn()
  const view = { current: { focus, state: { selection: { main: { from: 0, to: 0 } } } } }
  let picker!: ReturnType<typeof usePromptPicker>
  function List() {
    picker = usePromptPicker(view as never, true)
    return <PromptPicker state={picker} choices={[{ label: 'Plan', icon: AtSign, choose: vi.fn() }]} />
  }
  const { host } = await render(<List />)
  expect(watchers).toHaveLength(0)
  await act(async () => picker.show({ kind: 'files', query: '', from: 0, to: 1, source: 'mention' }))
  expect(host.querySelector('[role="option"]')).not.toBeNull()
  expect(watchers).toHaveLength(1)
  await act(async () => watchers[0].onclose!())
  expect(picker.picker).toBeNull()
  expect(focus).toHaveBeenCalled()
  expect(watchers).toHaveLength(0)
})
