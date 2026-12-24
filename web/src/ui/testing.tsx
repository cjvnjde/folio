import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { onTestFinished } from 'vitest'

// React components and hooks in unit tests. The test file needs a page:
// start it with "@vitest-environment jsdom".
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

/** Shows a component on the page until the test ends, or it is unmounted. */
export function render(node: ReactNode, className = '') {
  const host = document.body.appendChild(document.createElement('div'))
  host.className = className
  const root = createRoot(host)
  const unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
  onTestFinished(unmount)
  act(() => root.render(node))
  return { host, rerender: (next: ReactNode) => act(() => root.render(next)), unmount }
}

/** Runs a hook and gives its last result. */
export function renderHook<P, R>(use: (props: P) => R, initial: P) {
  const result = { current: undefined as R }
  function Host(props: { value: P }) {
    result.current = use(props.value)
    return null
  }
  const { rerender, unmount } = render(<Host value={initial} />)
  return { result, unmount, rerender: (props: P) => rerender(<Host value={props} />) }
}

/** Types into a field the way React notices it. */
export function type(field: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
  })
}
