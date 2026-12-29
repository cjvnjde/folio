import { expect, it } from 'vitest'
import { headerLabel, splitTitle } from './titles'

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

it('says what a page is called in its header', () => {
  const name = (path: string, kind: 'note' | 'asset' = 'asset') => headerLabel({ path, kind })
  expect(name('Trips/Lisbon.md', 'note')).toBe('Lisbon')
  expect(name('assets/How a note is saved.excalidraw')).toBe('How a note is saved')
  expect(name('assets/prices.csv')).toBe('prices.csv')
})
