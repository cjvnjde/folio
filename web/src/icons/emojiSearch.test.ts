import { describe, expect, it } from 'vitest'
import { baseOf, choices, emojiForTone, findEmoji, searchEmoji, toneChoices } from './emojiSearch'

const top = (query: string, count = 8) =>
  searchEmoji(query)
    .slice(0, count)
    .map(({ item }) => item.emoji)

describe('searchEmoji', () => {
  it('ranks names before keywords and keeps Unicode order for ties', () => {
    expect(top('rocket', 1)).toEqual(['🚀'])
    expect(top('cat', 1)).toEqual(['🐈'])
    expect(top('cat')).toContain('🐱')
    expect(top('heart', 12)).toContain('❤️')
    expect(top('red heart', 1)).toEqual(['❤️'])
  })

  it('omits skin-tone duplicates from the default grid while keeping hair and family variants', () => {
    const emojis = new Set(choices.map(({ item }) => item.emoji))
    expect(emojis.has('👋')).toBe(true)
    expect(emojis.has('👋🏻')).toBe(false)
    expect(emojis.has('👍🏿')).toBe(false)
    expect(emojis.has('👩‍🦰')).toBe(true)
    expect(emojis.has('👨‍👩‍👧')).toBe(true)
    expect(choices.length).toBeLessThan(2100)
  })

  it('maps skin tones on tone-capable emoji and resolves toned emoji back to their base', () => {
    const wave = findEmoji('👋')!
    expect(emojiForTone(wave, '')).toMatchObject({ emoji: '👋' })
    expect(emojiForTone(wave, 'medium')).toMatchObject({ emoji: '👋🏽' })
    expect(toneChoices(wave).map(({ item }) => item.emoji)).toEqual(['👋', '👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿'])

    const rocket = findEmoji('🚀')!
    expect(emojiForTone(rocket, 'dark').emoji).toBe('🚀')
    expect(toneChoices(rocket)).toEqual([])

    // Hair variants and couples support single-tone rendering too.
    expect(emojiForTone(findEmoji('👩‍🦰')!, 'dark').emoji).toBe('👩🏿‍🦰')
    expect(emojiForTone(findEmoji('🧑‍🤝‍🧑')!, 'medium').emoji).toBe('🧑🏽‍🤝‍🧑🏽')

    expect(findEmoji('👍🏿')?.variant).toBe(true)
    expect(baseOf('👍🏿')?.item.emoji).toBe('👍')
  })

  it('keeps plain searches clean and finds explicit skin tones on request', () => {
    expect(top('light', 10).every((emoji) => !/[\u{1F3FB}-\u{1F3FF}]/u.test(emoji))).toBe(true)
    expect(top('thumbs up dark', 3)).toContain('👍🏿')
    expect(top('waving hand light skin', 3)).toContain('👋🏻')
    expect(top('👍🏿')).toEqual(['👍🏿'])
  })

  it('tolerates typos and partial words', () => {
    expect(top('rokcet', 1)).toEqual(['🚀'])
    expect(top('calender')).toContain('📅')
    expect(top('lightbulb')).toContain('💡')
    expect(top('umbrel')).toContain('☂️')
    expect(top('rocet', 1)).toEqual(['🚀'])
    expect(top('piza', 1)).toEqual(['🍕'])
    expect(top('compter', 3)).toContain('🖥️')
    // A typo is close to the start of a word, not to a piece inside it:
    // "rokcet" is not "(g)rocery", so no shopping carts.
    expect(top('rokcet', 12)).not.toContain('🛒')
    // Short idea names need the exact word: "kart" is not "art".
    expect(top('kart', 12)).not.toContain('🎨')
  })

  it('finds related ideas', () => {
    expect(top('happy', 12)).toContain('😀')
    expect(top('budget', 12)).toContain('💰')
    expect(top('idea', 12)).toContain('💡')
    expect(top('programming', 12)).toContain('💻')
    expect(top('deadline', 12)).toContain('⏰')
    expect(top('recipes', 12)).toContain('🍳')
    expect(top('secrity', 12)).toContain('🔒')
  })

  it('requires every word and matches a typed emoji', () => {
    expect(top('cat heart', 3)).toContain('😻')
    expect(searchEmoji('zzqqx')).toEqual([])
    // A longer description shows emoji matching most of its words.
    expect(top('quarterly tax paperwork', 30)).toContain('💰')
    expect(top('🚀')).toEqual(['🚀'])
    expect(findEmoji('❤')?.item.emoji).toBe('❤️')
  })
})
