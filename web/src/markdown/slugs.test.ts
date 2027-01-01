import { expect, it } from 'vitest'
import { headingSlugs } from './slugs'
import cases from './slugs.cases.json'

// internal/links has the same rule and reads the same cases.
it('gives headings the anchors that the server knows too', () => {
  const slug = headingSlugs()
  expect(cases.map(({ title }) => ({ title, slug: slug(title) }))).toEqual(cases)
})
