import { expect, it } from 'vitest'
import { atWords, isQuote, placeOf, titleWords } from './quotes'

it('reads the words of a title', () => {
  expect(titleWords(String.raw`"They say \"slow\" and *really*  long"`)).toBe(
    'They say "slow" and really long',
  )
})

it('tells a quote from the name of a page', () => {
  expect(isQuote('Encyclopedia, 2026')).toBe(false)
  expect(isQuote('frightening … violent')).toBe(false)
  expect(isQuote('frightening and violent')).toBe(true)
  expect(isQuote('慢电影让人们平静下来')).toBe(true)
})

it('opens a page at the words', () => {
  expect(atWords('https://a.example/', 'well-known, true … and more')).toBe(
    'https://a.example/#:~:text=well%2Dknown%2C%20true',
  )
  expect(atWords('https://a.example/#part', 'one')).toBe('https://a.example/#part:~:text=one')
  expect(atWords('https://a.example/', 'a b c d e f g h i j k l')).toBe(
    'https://a.example/#:~:text=a%20b%20c%20d,i%20j%20k%20l',
  )
  expect(atWords('https://a.example/paper.pdf', 'one')).toBe('https://a.example/paper.pdf')
  expect(atWords('https://a.example/pdf/12#page=4', 'one')).toBe('https://a.example/pdf/12#page=4')
  expect(atWords('Films/Slow%20ones.md', 'one')).toBe('Films/Slow%20ones.md')
})

it('names the place of a source', () => {
  expect(placeOf('https://www.a.example/paper.pdf#page=4')).toBe('a.example, page 4')
  expect(placeOf('Films/Slow%20ones.md#Best')).toBe('Films/Slow ones#Best')
  expect(placeOf('Films/Scan.pdf#page=9', '2')).toBe('Films/Scan.pdf, page 2')
  expect(placeOf('Films/Catching%20Fire.srt#line=408')).toBe('Films/Catching Fire.srt, line 408')
  expect(placeOf('Films/Slow%20ones.md', undefined, '12')).toBe('Films/Slow ones, line 12')
  expect(placeOf('Films/100%.md')).toBe('Films/100%')
})
