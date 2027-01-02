import { useRef, useState, type CSSProperties } from 'react'
import { Popover } from '@base-ui/react/popover'
import { ChevronDown } from 'lucide-react'
import {
  HIGHLIGHT_COLORS,
  TEXT_COLORS,
  type HighlightColorId,
  type TextColorId,
} from '../../markdown/textColors'
import { PopoverPopup } from '../../ui/PopoverPopup'
import { isLeft } from '../../ui/takeFocus'
import type { ActiveColors, EditorHandle } from '../types'

const inkVar = (value: string | null) =>
  !value ? undefined : value.startsWith('#') ? value : `var(--ink-${value})`

const hlVar = (value: string | null) =>
  !value ? undefined : value.startsWith('#') ? value : `var(--hl-${value})`

function labelOf(list: readonly { id: string; label: string }[], value: string | null, fallback: string) {
  if (value === null) return 'Mixed'
  if (!value) return fallback
  return list.find((item) => item.id === value)?.label ?? value
}

/** Live 'A' indicator showing the active text color and highlight background. */
export function ColorGlyph({ colors }: { colors?: ActiveColors }) {
  const text = colors?.text ?? ''
  const highlight = colors?.highlight ?? ''
  const style = {
    color: inkVar(text),
    background: hlVar(highlight),
    '--bar-color': inkVar(text) ?? 'var(--muted)',
  } as CSSProperties
  return (
    <span className="color-glyph" style={style} aria-hidden="true">
      A
    </span>
  )
}

/** Curated text color and highlight swatch rows, shared by the desktop popover and mobile tray. */
export function ColorSwatches({
  colors,
  onTextColor,
  onHighlightColor,
}: {
  colors: ActiveColors
  onTextColor: (id: TextColorId) => void
  onHighlightColor: (id: HighlightColorId) => void
}) {
  return (
    <div className="color-swatches">
      <div className="color-section">
        <div className="color-section-head">
          <span>Text color</span>
          <span className="color-section-current">{labelOf(TEXT_COLORS, colors.text, 'Default')}</span>
        </div>
        <div className="color-row" role="group" aria-label="Text color">
          {TEXT_COLORS.map(({ id, label }) => {
            const selected = id === 'default' ? colors.text === '' : colors.text === id
            return (
              <button
                key={id}
                type="button"
                className="color-swatch"
                title={`Text: ${label}`}
                aria-label={`Text color: ${label}`}
                aria-pressed={selected}
                style={{ color: id === 'default' ? 'var(--fg)' : `var(--ink-${id})` }}
                onClick={() => onTextColor(id)}
              >
                A
              </button>
            )
          })}
        </div>
      </div>
      <div className="color-section">
        <div className="color-section-head">
          <span>Highlight</span>
          <span className="color-section-current">{labelOf(HIGHLIGHT_COLORS, colors.highlight, 'None')}</span>
        </div>
        <div className="color-row" role="group" aria-label="Highlight color">
          {HIGHLIGHT_COLORS.map(({ id, label }) => {
            const selected = id === 'none' ? colors.highlight === '' : colors.highlight === id
            return (
              <button
                key={id}
                type="button"
                className={id === 'none' ? 'color-swatch is-none' : 'color-swatch'}
                title={`Highlight: ${label}`}
                aria-label={`Highlight: ${label}`}
                aria-pressed={selected}
                style={{ background: id === 'none' ? 'transparent' : `var(--hl-${id})` }}
                onClick={() => onHighlightColor(id)}
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}

export function ColorMenu({
  editor,
  colors,
  onOpenChange,
}: {
  editor: {
    current: Partial<Pick<EditorHandle, 'colors' | 'setTextColor' | 'setHighlightColor' | 'focus'>> | null
  }
  colors?: ActiveColors
  onOpenChange?: (open: boolean) => void
}) {
  const [, refresh] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const active = editor.current?.colors?.() ?? colors ?? { text: '', highlight: '' }
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (open) refresh((n) => n + 1)
        onOpenChange?.(open)
      }}
      onOpenChangeComplete={(open) => {
        if (!open && isLeft(trigger.current, '.color-menu')) editor.current?.focus?.()
      }}
    >
      <Popover.Trigger
        ref={trigger}
        className="ai-menu-trigger color-menu-trigger"
        aria-label="Text and highlight color"
        title="Text and highlight color"
        onMouseDown={(event) => event.preventDefault()}
      >
        <ColorGlyph colors={active} />
        <ChevronDown size={13} />
      </Popover.Trigger>
      <PopoverPopup
        layer="ai-menu-anchor"
        className="menu ai-menu color-menu"
        label="Text and highlight color"
        align="end"
        initialFocus={false}
        finalFocus={false}
        onMouseDown={(event) => event.preventDefault()}
      >
        <ColorSwatches
          colors={active}
          onTextColor={(id) => {
            editor.current?.setTextColor?.(id)
            refresh((n) => n + 1)
          }}
          onHighlightColor={(id) => {
            editor.current?.setHighlightColor?.(id)
            refresh((n) => n + 1)
          }}
        />
      </PopoverPopup>
    </Popover.Root>
  )
}
