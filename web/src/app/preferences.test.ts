import { expect, it } from 'vitest'
import { parsePreferences } from './preferences'

const defaults = {
  left: true,
  width: 264,
  source: false,
  theme: undefined,
  fontSize: 0,
  contentWidth: 'narrow',
  side: null,
  outline: false,
  chatMinimized: false,
  chatBeside: false,
  chatWidth: undefined,
  chatHeight: undefined,
  outlineWidth: undefined,
  reviewWidth: undefined,
  revealMarkup: false,
  invisibles: false,
  spelling: true,
  spellingLanguages: undefined,
  shortcuts: {},
  ai: { enabled: true },
}

it('starts with the defaults, and with the chat folded away while there is no AI', () => {
  expect(parsePreferences(null, true)).toEqual(defaults)
  expect(parsePreferences({}, false)).toEqual({ ...defaults, chatMinimized: true })
})

it('keeps everything that was chosen, except for the open side panel', () => {
  const chosen = {
    left: false,
    width: 300,
    source: true,
    theme: 'dark',
    fontSize: 18,
    contentWidth: 'medium',
    side: 'Chat',
    outline: true,
    chatMinimized: true,
    chatBeside: true,
    chatWidth: 500,
    chatHeight: 240,
    outlineWidth: 250,
    reviewWidth: 320,
    revealMarkup: true,
    invisibles: true,
    spelling: false,
    spellingLanguages: ['en-gb', '5f0c'],
    shortcuts: { chat: ['Mod-Shift-c'], rename: [] },
    ai: { enabled: false },
  }
  expect(parsePreferences(chosen, true)).toEqual({ ...chosen, side: null })
})

it('reads the page width of earlier versions', () => {
  expect(parsePreferences({ wide: true }, true).contentWidth).toBe('wide')
  expect(parsePreferences({ wide: true, contentWidth: 'narrow' }, true).contentWidth).toBe('narrow')
})

it('ignores values that cannot be right', () => {
  const damaged = {
    left: null,
    width: 'wide',
    source: 1,
    theme: 'pink',
    fontSize: 40,
    contentWidth: 7,
    chatMinimized: 'no',
    chatBeside: 'yes',
    chatWidth: null,
    chatHeight: '240px',
    outlineWidth: {},
    reviewWidth: 'x',
    spellingLanguages: 'en',
    shortcuts: { chat: 'Mod-d', search: [1], unknown: ['Mod-d'] },
    ai: null,
  }
  expect(parsePreferences(damaged, true)).toEqual(defaults)
  expect(parsePreferences({ fontSize: 14.5 }, true).fontSize).toBe(0)
  expect(parsePreferences('text', true)).toEqual(defaults)
})
