// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { clearState, readState } from './appState'
import { noteChecksSpelling, setGlobalSpelling, setNoteSpelling, useNoteSpelling } from './noteSpelling'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  clearState()
})

it('defaults to on and stores only off in app state', () => {
  expect(noteChecksSpelling('n1')).toBe(true)
  expect(readState('spelling:n1')).toBeUndefined()

  setNoteSpelling('n1', false)
  expect(noteChecksSpelling('n1')).toBe(false)
  expect(readState('spelling:n1')).toBe(false)

  setNoteSpelling('n1', true)
  expect(noteChecksSpelling('n1')).toBe(true)
  expect(readState('spelling:n1')).toBeUndefined()
})

it('updates components subscribed to the same note immediately', async () => {
  function View({ id }: { id: string }) {
    const [on, set] = useNoteSpelling(id)
    return <button onClick={() => set(!on)}>{on ? 'on' : 'off'}</button>
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  onTestFinished(() => {
    act(() => root.unmount())
    host.remove()
  })
  await act(async () =>
    root.render(
      <>
        <View id="n1" />
        <View id="n1" />
      </>,
    ),
  )
  const [first, second] = host.querySelectorAll('button')
  expect([first.textContent, second.textContent]).toEqual(['on', 'on'])

  await act(async () => first.click())
  expect([first.textContent, second.textContent]).toEqual(['off', 'off'])

  await act(async () => setNoteSpelling('n1', true))
  expect([first.textContent, second.textContent]).toEqual(['on', 'on'])
})

it('stores global spell check under prefs.spelling', () => {
  setGlobalSpelling(false)
  expect(readState('prefs.spelling')).toBe(false)
  setGlobalSpelling(true)
  expect(readState('prefs.spelling')).toBe(true)
})
