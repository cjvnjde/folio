// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import type { Transcription } from '../../voice/voiceJobs'
import type { VoiceNotes } from '../../voice/voiceNotes'
import { enterPastMark } from './dictatedMark'
import { continueMarkdown } from '../typing/enter'
import { openNote } from '../testing/testNote'
import { apply, backspace, del, editorState, show, type } from '../testing/testState'

const M = '[Dictated 0:28](assets/a.m4a)'
const G = '[Dictated](b.m4a)'
const note = (text: string) => editorState(text.replaceAll('🎤', M).replaceAll('🎙', G))
const seen = (state: EditorState) => show(state).replaceAll(M, '🎤').replaceAll(G, '🎙')
const select = (state: EditorState, anchor: number) =>
  apply(state, { selection: { anchor }, userEvent: 'select' })
/** Deletes a range the way the browser reports it. */
const cut = (state: EditorState, from: number, to: number, userEvent = 'delete.backward') =>
  apply(state, { changes: { from, to }, userEvent })

describe('the caret beside the microphone at the end of a line', () => {
  it('stays in front of it', () => {
    const state = note('‸Hello 🎤\n\nNext')
    const end = state.doc.line(1).to
    expect(seen(select(state, end))).toBe('Hello‸ 🎤\n\nNext')
    expect(seen(select(note('‸- Hello 🎤'), 2 + 5 + 1 + M.length))).toBe('- Hello‸ 🎤')
    // Another one is not at the end.
    const middle = 'Hello '.length + M.length
    expect(seen(select(note('‸Hello 🎤 you'), middle))).toBe('Hello 🎤‸ you')
  })
  it('writes in front of it', () => {
    expect(seen(type(note('Hello‸ 🎤'), '!'))).toBe('Hello!‸ 🎤')
    expect(seen(type(note('Hello‸ 🎤'), ' you'))).toBe('Hello you‸ 🎤')
    expect(seen(type(note('Hello 🎤‸'), ' you'))).toBe('Hello you‸ 🎤')
    expect(seen(type(note('Hello 🎤‸'), 'x', 'input.paste'))).toBe('Hellox‸ 🎤')
    expect(seen(type(note('Hello 🎤‸ you'), ' there'))).toBe('Hello 🎤 there‸ you')
    // With all words gone, new ones take their place.
    expect(seen(type(note('‸🎤'), 'x'))).toBe('x‸ 🎤')
    expect(seen(type(note('- 🎤‸'), 'x'))).toBe('- x‸ 🎤')
    expect(seen(type(note('‸ 🎤'), 'x'))).toBe('x‸ 🎤')
  })
  it('starts a new line without it', () => {
    const enter = (marked: string) => {
      let state = note(marked)
      const view = {
        get state() {
          return state
        },
        dispatch: (spec: Parameters<EditorState['update']>[0]) => (state = state.update(spec).state),
      } as unknown as EditorView
      if (!enterPastMark(continueMarkdown)(view)) continueMarkdown(view)
      const after = seen(state)
      undo(view)
      expect(seen(state)).toBe(marked)
      return after
    }
    expect(enter('- Hello‸ 🎤')).toBe('- Hello 🎤\n- ‸')
    expect(enter('> Hello‸ 🎤')).toBe('> Hello 🎤\n> ‸')
    expect(enter('- Hel‸lo 🎤')).toBe('- Hel\n- ‸lo 🎤')
  })
})

describe('deleting', () => {
  it('takes letters and not the microphone', () => {
    expect(seen(backspace(note('Hello‸ 🎤')))).toBe('Hell‸ 🎤')
    // The browser sees one thing in front of the caret.
    const size = M.length + 1
    expect(seen(cut(note('Hello 🎤‸ you'), 5, 5 + size))).toBe('Hell 🎤‸ you')
    expect(seen(cut(note('A word 🎤‸ you'), 2, 6 + size))).toBe('A ‸ 🎤 you')
  })
  it('goes on behind it with the other key', () => {
    const size = M.length + 1
    expect(seen(cut(note('Hello‸ 🎤\nyou'), 5, 5 + size, 'delete.forward'))).toBe('Hello‸ 🎤you')
    expect(seen(cut(note('Hello‸ 🎤, you'), 5, 5 + size, 'delete.forward'))).toBe('Hello‸ 🎤 you')
    expect(seen(cut(note('Hello‸ 🎤'), 5, 5 + size, 'delete.forward'))).toBe('Hello‸ 🎤')
  })
  it('takes the microphone when no word is left', () => {
    expect(seen(backspace(backspace(note('One\n\nH‸ 🎤'))))).toBe('One\n\n‸')
    expect(seen(backspace(note('- 🎤‸')))).toBe('- ‸')
    expect(seen(type(note('- ‸One two‸ 🎤'), '', 'delete.selection'))).toBe('- ‸🎤')
    expect(seen(del(note('One‸\n🎤')))).toBe('One‸🎤')
  })
  it('keeps it while a part of the paragraph is there', () => {
    expect(seen(type(note('One ‸two 🎤‸'), '', 'delete.selection'))).toBe('One ‸ 🎤')
    expect(seen(type(note('One ‸two 🎤‸'), 'three'))).toBe('One three‸ 🎤')
    expect(seen(type(note('- ‸One two 🎤‸'), 'Three'))).toBe('- Three‸ 🎤')
    expect(seen(type(note('‸One‸ two 🎤'), ''))).toBe('‸ two 🎤')
  })
  it('takes it with the whole paragraph, and undo brings it back', () => {
    let state = type(note('A\n\n‸One two 🎤‸\n\nB'), '', 'delete.selection')
    expect(seen(state)).toBe('A\n\n‸\n\nB')
    undo({ state, dispatch: (tr) => (state = tr.state) })
    expect(seen(state)).toBe('A\n\n‸One two 🎤‸\n\nB')
    expect(seen(type(note('O‸ne\n\ntwo 🎤‸'), '', 'delete.selection'))).toBe('O‸')
    // It moves along with what is cut, and with text that has it.
    expect(seen(type(note('One ‸two 🎤‸'), '', 'delete.cut'))).toBe('One ‸')
    expect(seen(type(note('‸One 🎤‸'), `Two ${M}`, 'input.paste'))).toBe('Two 🎤‸')
    // Alone it can be selected.
    expect(seen(type(note('One‸ 🎤‸'), '', 'delete.selection'))).toBe('One‸')
  })
})

describe('words that arrive', () => {
  const arrive = (marked: string, words: string) => {
    const state = note(marked)
    const from = state.doc.toString().indexOf('[')
    return seen(apply(state, { changes: { from, insert: words + ' ' }, userEvent: 'input.ai' }))
  }
  it('leave the caret behind them if it waits there', () => {
    expect(arrive('Hello‸ 🎤', 'my friend.')).toBe('Hello my friend.‸ 🎤')
    expect(arrive('‸🎤', 'Hello.')).toBe('Hello.‸ 🎤')
    expect(arrive('‸🎤', 'Hello.\n\nYou.')).toBe('Hello.\n\nYou.‸ 🎤')
    expect(arrive('He‸llo 🎤', 'you.')).toBe('He‸llo you. 🎤')
  })
})

describe('on the page', () => {
  const entries = [{ id: 'a', path: 'assets/a.m4a', kind: 'asset' }] as Entry[]
  function voice(now?: Transcription) {
    let draw = () => {}
    const fake = {
      transcribes: true,
      transcription: () => now,
      transcribe: vi.fn(),
      dismiss: vi.fn(),
      subscribe: (listener: () => void) => {
        draw = listener
        return () => {}
      },
    }
    return {
      fake,
      voice: fake as unknown as VoiceNotes,
      show: (next?: Transcription) => {
        now = next
        draw()
      },
    }
  }
  const mic = () => document.querySelector<HTMLElement>('.folio-mic')!

  it('is a small microphone after text, and says more without it', async () => {
    const { voice: notes, show } = voice()
    const { view } = await openNote(`Hello ${M}`, { entries, voice: notes })
    expect(view.contentDOM.textContent).toBe('Hello')
    // Both go to the next line together.
    expect(mic().closest('.folio-together')?.textContent).toBe('Hello')
    expect(mic().title).toBe('Recording 0:28')
    show({ state: 'running', progress: 0.4 })
    expect(mic().textContent).toBe('Transcribing… 40%')
    show({ state: 'failed', error: 'No.' })
    expect(mic().textContent).toBe('Not transcribed')
    show()
    const before = mic()
    view.dispatch({ changes: { from: 0, to: 6 } })
    expect(mic().textContent).toBe('0:28')
    expect(mic()).toBe(before)
  })
  it('stays a link where it is no recording', async () => {
    const { view } = await openNote(
      '[Dictated](https://example.com) [My talk](assets/a.m4a) ![Dictated](x.png)',
      {
        entries,
      },
    )
    expect(mic()).toBeNull()
    expect(view.contentDOM.textContent).toContain('My talk')
  })
  it('opens a player that can delete the recording', async () => {
    const { fake, voice: notes } = voice()
    const assetURL = async () => 'blob:a'
    const { view, text } = await openNote(`Hello ${M}\n\nBye`, { entries, voice: notes, assetURL })
    mic().click()
    const player = await vi.waitUntil(() => document.querySelector('[role="dialog"]'))
    expect([...player.querySelectorAll('button')].map((b) => b.title).filter(Boolean)).toEqual([
      'Play',
      'Download',
      'Delete recording',
    ])
    // Its words are there, so there is nothing to ask for.
    expect(player.textContent).not.toContain('Transcribe')
    player.querySelector<HTMLElement>('[title="Delete recording"]')!.click()
    expect(text()).toBe('Hello\n\nBye')
    expect(fake.dismiss).toHaveBeenCalledWith('a')
    // An undo is the next key away.
    await vi.waitFor(() => expect(view.hasFocus).toBe(true))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    undo(view)
    expect(text()).toBe(`Hello ${M}\n\nBye`)
  })
  it('gets the words of a recording that has none', async () => {
    const { fake, voice: notes } = voice()
    await openNote(M, { entries, voice: notes, assetURL: async () => 'blob:a' })
    mic().click()
    const ask = await vi.waitUntil(() =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === 'Transcribe'),
    )
    ask.click()
    expect(fake.transcribe).toHaveBeenCalledWith('a', 'note')
  })
})
