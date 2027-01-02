// @vitest-environment jsdom
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '../../ui/testing'
import type { ActiveColors, Alignment, Format, HighlightColorId, TextColorId } from '../types'
import { AlignMenu } from './AlignMenu'
import { ColorMenu } from './ColorMenu'
import { TypingTools } from './TypingTools'

const click = (el: HTMLElement) => act(() => el.click())

function makeEditor(initial?: { align?: Alignment; colors?: ActiveColors }) {
  let align: Alignment = initial?.align ?? 'left'
  const colors: ActiveColors = { text: '', highlight: '', ...initial?.colors }
  const format = vi.fn((kind: Format) => {
    if (kind === 'alignLeft') align = 'left'
    else if (kind === 'alignCenter') align = 'center'
    else if (kind === 'alignRight') align = 'right'
  })
  const setTextColor = vi.fn((id: TextColorId) => {
    colors.text = id === 'default' || colors.text === id ? '' : id
  })
  const setHighlightColor = vi.fn((id: HighlightColorId) => {
    colors.highlight = id === 'none' || colors.highlight === id ? '' : id
  })
  const editor = {
    current: {
      focus: vi.fn(),
      inText: () => true,
      blockType: () => 'text' as Format,
      alignment: () => align,
      formats: () => [] as Format[],
      colors: () => ({ ...colors }),
      format,
      setTextColor,
      setHighlightColor,
      insertBlock: vi.fn(),
      watchReading: () => () => {},
    },
  }
  return { editor, format, setTextColor, setHighlightColor }
}

describe('ColorMenu', () => {
  it('opens the unified swatch popover and applies text and highlight colors without closing', () => {
    const { editor, setTextColor, setHighlightColor } = makeEditor()
    render(<ColorMenu editor={editor} colors={{ text: '', highlight: '' }} />)

    const trigger = document.querySelector<HTMLButtonElement>('.color-menu-trigger')!
    click(trigger)
    expect(document.querySelector('.color-menu')).not.toBeNull()

    click(document.querySelector<HTMLButtonElement>('button[aria-label="Text color: Red"]')!)
    expect(setTextColor).toHaveBeenCalledWith('red')
    expect(document.querySelector('.color-menu')).not.toBeNull()
    expect(document.querySelector('button[aria-label="Text color: Red"]')?.getAttribute('aria-pressed')).toBe(
      'true',
    )

    click(document.querySelector<HTMLButtonElement>('button[aria-label="Highlight: Yellow"]')!)
    expect(setHighlightColor).toHaveBeenCalledWith('yellow')
    expect(
      document.querySelector('button[aria-label="Highlight: Yellow"]')?.getAttribute('aria-pressed'),
    ).toBe('true')
  })
})

describe('AlignMenu', () => {
  it('switches paragraph alignment and shows the current selection', () => {
    const { editor, format } = makeEditor({ align: 'left' })
    render(<AlignMenu editor={editor} />)

    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Alignment: Align left"]')!
    click(trigger)

    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    expect(items.map((el) => el.textContent?.trim())).toEqual(['Align left', 'Align center', 'Align right'])
    click(items[1])
    expect(format).toHaveBeenCalledWith('alignCenter')
  })
})

describe('TypingTools mobile formatting controls', () => {
  it('toggles the color swatch drawer and exposes alignment buttons in passage mode', () => {
    const { editor, format, setTextColor } = makeEditor()
    render(
      <TypingTools
        editor={editor as never}
        typing={false}
        passage={{ formats: [], colors: { text: '', highlight: '' }, cancel: vi.fn() }}
      />,
    )

    const colorBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Text and highlight color"]',
    )!
    expect(document.querySelector('.typing-color-tray')).toBeNull()
    click(colorBtn)
    expect(document.querySelector('.typing-color-tray')).not.toBeNull()

    click(document.querySelector<HTMLButtonElement>('button[aria-label="Text color: Blue"]')!)
    expect(setTextColor).toHaveBeenCalledWith('blue')

    click(document.querySelector<HTMLButtonElement>('button[aria-label="Align center"]')!)
    expect(format).toHaveBeenCalledWith('alignCenter')
  })
})
