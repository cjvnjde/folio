import { describe, expect, it } from 'vitest'
import { findEmoji, searchEmoji } from './emojiSearch'

const top = (query: string, count = 8) => searchEmoji(query).slice(0, count).map(({ item }) => item.emoji)

describe('searchEmoji', () => {
  it('ranks names before keywords and keeps Unicode order for ties', () => {
    expect(top('rocket', 1)).toEqual(['🚀'])
    expect(top('cat', 1)).toEqual(['🐈'])
    expect(top('cat')).toContain('🐱')
    expect(top('heart', 12)).toContain('❤️')
    expect(top('red heart', 1)).toEqual(['❤️'])
  })

  it('tolerates typos and partial words', () => {
    expect(top('rokcet', 1)).toEqual(['🚀'])
    expect(top('calender')).toContain('📅')
    expect(top('lightbulb')).toContain('💡')
    expect(top('umbrel')).toContain('☂️')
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
