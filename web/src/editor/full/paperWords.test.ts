// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import {
  findSearched,
  findWords,
  isRepeated,
  joinLines,
  linesOf,
  readLetters,
  wholeWords,
} from './paperWords'

/** The text of each place that was found. */
const textsOf = (pieces: string[], places: ReturnType<typeof findWords>) =>
  places.map(({ from, to }) => {
    const parts = pieces.slice(from[0], to[0] + 1)
    parts[parts.length - 1] = parts.at(-1)!.slice(0, to[1])
    parts[0] = parts[0].slice(from[1])
    return parts.join('|')
  })
const found = (pieces: string[], words: string, chosen?: number[]) =>
  textsOf(pieces, findWords(readLetters(pieces), words, chosen))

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
  it('are where someone chose them when the page has them twice', () => {
    const page = ['Half of', ' them. The other', ' half of', ' them. Then all.']
    const letters = readLetters(page)
    expect(isRepeated(letters, 'half of them … all')).toBe(true)
    expect(isRepeated(letters, 'the other')).toBe(false)
    expect(found(page, 'half of them')).toEqual(['Half of| them'])
    expect(found(page, 'half of them', [2])).toEqual(['Half of| them'])
    // The letter before which someone began to select, also inside of the first word.
    for (const at of [18, 20])
      expect(found(page, 'half of them … then all', [at])).toEqual(['half of| them', 'Then all'])
    expect(found(page, 'half of them', [99])).toEqual(['Half of| them'])
  })
  it('are not guessed', () => {
    expect(found(['Practice tests help.'], 'Reading twice helps.')).toEqual([])
    expect(found(['Practice tests help.'], '…')).toEqual([])
  })
})

describe('words that someone searched for in PDFs', () => {
  const searched = (pieces: string[], words: string) =>
    textsOf(pieces, findSearched(readLetters(pieces), words))
  it('are found at each place, or one by one when they are not together', () => {
    const page = ['Calm water before Sun-', 'rise. After sunrise the', ' water moves.']
    expect(searched(page, 'sunrise')).toEqual(['Sun-|rise', 'sunrise'])
    expect(searched(page, 'calm water')).toEqual(['Calm water'])
    expect(searched(page, 'water sunrise')).toEqual(['water', 'Sun-|rise', 'sunrise', 'water'])
    expect(searched(page, 'snow')).toEqual([])
  })
  it('begin where a word does, not in letters that meet by chance', () => {
    expect(searched(['An art. We start. A cafe\u0301art.', 'For ice, a service.'], 'art')).toEqual(['art'])
    expect(searched(['The fair ain, the rainy day'], 'rain')).toEqual(['rain'])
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
  it('knows a hyphen in a line from one at its end', () => {
    const layer = document.createElement('div')
    layer.innerHTML =
      '<span>One experime-</span><br><span>nt on long</span><span>-</span><span class="x">term effects of a long-</span><br><span>term</span>'
    const page = linesOf(layer)
    expect(page).toBe('One experime-\nnt on long-term effects of a long-\nterm')
    expect(joinLines('One experime-\nnt', page)).toBe('One experiment')
    expect(joinLines('a long-\nterm', page)).toBe('a long-term')
  })
})
