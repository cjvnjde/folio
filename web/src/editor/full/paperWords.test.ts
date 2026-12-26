import { describe, expect, it } from 'vitest'
import { findWords, joinLines, readLetters, wholeWords } from './paperWords'

/** The text of each place that was found. */
function found(pieces: string[], words: string) {
  return findWords(readLetters(pieces), words).map(({ from, to }) => {
    const parts = pieces.slice(from[0], to[0] + 1)
    parts[parts.length - 1] = parts.at(-1)!.slice(0, to[1])
    parts[0] = parts[0].slice(from[1])
    return parts.join('|')
  })
}

describe('words in the text of a PDF', () => {
  it('are found over several lines, also when one ends in the middle of a word', () => {
    expect(found(['Feedback made the differ-', 'ence larger.'], 'made the difference')).toEqual([
      'made the differ-|ence',
    ])
  })
  it('are found with other quotation marks, accents and joined letters', () => {
    expect(found(['A “ﬁne” cafe\u0301 there'], '"fine" café')).toEqual(['ﬁne” cafe'])
  })
  it('are found one after the other when some are left out', () => {
    expect(
      found(['Half saw the answer.', 'All took a test. Half saw it.'], 'took a test … half saw'),
    ).toEqual(['took a test', 'Half saw'])
  })
  it('are marked up to the end of a page when they go on in the next one', () => {
    const page = ['After one week the group that was tested']
    expect(found(page, 'the group that was tested remembered more')).toEqual(['the group that was tested'])
    expect(found(page, 'was testing')).toEqual([])
  })
  it('are not guessed', () => {
    expect(found(['Practice tests help.'], 'Reading twice helps.')).toEqual([])
    expect(found(['Practice tests help.'], '…')).toEqual([])
  })
})

describe('selected text', () => {
  it('has whole words at its ends', () => {
    expect(wholeWords('after each que', 'stion. All of them ans', 'wer.')).toBe(
      'question. All of them answer',
    )
    expect(wholeWords('each', ' question.', ' All')).toBe(' question.')
  })
  it('loses the breaks and hyphens of its lines', () => {
    expect(joinLines('remem-\nbered  slightly\nmore. ')).toBe('remembered slightly more.')
  })
  it('keeps the hyphen of a word that always has one', () => {
    expect(joinLines('a long-\nterm effect', 'Long-term memory. The long-term effect')).toBe(
      'a long-term effect',
    )
    expect(joinLines('the COVID-\n19 test')).toBe('the COVID-19 test')
  })
})
