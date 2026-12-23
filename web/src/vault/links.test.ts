import { expect, it } from 'vitest'
import { linkTarget } from './links'

it.each([
  ['Plan|the plan', 'Plan'],
  // The bar is escaped in a table.
  ['Work/Plan#next\\|the plan', 'Work/Plan#next'],
  ['R&amp;D', 'R&amp;D'],
])('reads where the wiki link [[%s]] leads', (written, target) => {
  expect(linkTarget(written, true)).toBe(target)
})

it.each([
  ['Plan.md', 'Plan.md'],
  ['<My plan.md>', 'My plan.md'],
  ['a\\_b\\(1\\).md', 'a_b(1).md'],
  ['R&amp;D.md', 'R&D.md'],
  ['caf&#233;&#xE9;.md', 'café' + 'é.md'],
  // An escape protects what follows it, and only punctuation can be escaped.
  ['R\\&amp;D.md', 'R&amp;D.md'],
  ['a\\b.md', 'a\\b.md'],
  ['a&other;b&c.md', 'a&other;b&c.md'],
  ['a&#9999999;.md', 'a\ufffd.md'],
])('reads where the link [](%s) leads', (written, target) => {
  expect(linkTarget(written, false)).toBe(target)
})
