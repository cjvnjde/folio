import { Suspense, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { prerender } from 'react-dom/static'
import { expect, it } from 'vitest'
import { lazyPart, LoadError } from './lazyPart'

async function render(node: ReactNode) {
  const errors: unknown[] = []
  const { prelude } = await prerender(<Suspense fallback="Loading">{node}</Suspense>, {
    onError: (error) => void errors.push(error),
  })
  return { html: await new Response(prelude).text(), errors }
}

it('shows the component once its code is there', async () => {
  const Greeting = lazyPart(async () => ({ name }: { name: string }) => <p>{name}</p>)
  const { html, errors } = await render(<Greeting name="Hello" />)
  expect(html).toContain('<p>Hello</p>')
  expect(errors).toEqual([])
})

it('shows the component at once if its code is there already', () => {
  const Greeting = lazyPart(() => () => <p>Hello</p>)
  const html = renderToString(<Suspense fallback="Loading">{<Greeting />}</Suspense>)
  expect(html).toContain('<p>Hello</p>')
  expect(html).not.toContain('Loading')
})

it('says what to do when the code of an older release is gone', async () => {
  const cause = new TypeError('Failed to fetch dynamically imported module')
  const Gone = lazyPart((): Promise<() => null> => Promise.reject(cause))
  const { errors } = await render(<Gone />)
  expect(errors[0]).toBeInstanceOf(LoadError)
  expect(errors[0]).toMatchObject({ message: expect.stringContaining('reload'), cause })
})
