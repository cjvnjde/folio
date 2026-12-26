import { expect, it } from 'vitest'
import { splitTitle } from './titles'

// icon_test.go has the same names.
it.each([
  ['🏖️ Porto', '🏖️', 'Porto'],
  ['1️⃣ First', '1️⃣', 'First'],
  ['🇺🇦 Kyiv', '🇺🇦', 'Kyiv'],
  ['🏴󠁧󠁢󠁳󠁣󠁴󠁿 Skye', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', 'Skye'],
  ['Porto 🏖️', '', 'Porto 🏖️'],
  ['🏖️Porto', '', '🏖️Porto'],
  ['🏖️', '', '🏖️'],
  ['1 First', '', '1 First'],
  ['🏖️ 🌊 Porto in June.', '🏖️', '🌊 Porto in June.'],
  ['✔️ Done', '✔️', 'Done'],
  ['● Draft', '', '● Draft'],
  ['✓ Done', '', '✓ Done'],
  ['➜ Next', '', '➜ Next'],
  ['→ Later', '', '→ Later'],
])('takes the icon out of the name %s', (name, icon, title) => {
  expect(splitTitle(name)).toEqual({ icon, title })
})
