import { useId, useState } from 'react'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { themes, widths } from './choices'
import { skinTones } from '../icons/emojiState'
import { demo } from '../lib/demo'
import { Select } from '../ui/Select'
import type { Session } from '../session/session'
import { shareState, stateShared } from '../sync/appState'
import type { Own } from './values'

const fontSizes = [
  { value: 0, label: 'Default' },
  ...Array.from({ length: 13 }, (_, i) => ({ value: i + 12, label: `${i + 12} px` })),
]

/** Whether this device looks like the others. Each device has this switch for itself. */
function SharedState() {
  const [shared, setShared] = useState(stateShared)
  return (
    <div className="settings-part" data-setting-id="sharedState">
      <label>
        Sync view and settings
        <input
          type="checkbox"
          role="switch"
          checked={shared}
          onChange={({ target }) => {
            shareState(target.checked)
            setShared(stateShared())
          }}
        />
      </label>
      <small>
        {shared
          ? 'Open folders, panels, reading positions and settings are the same as on your other devices.'
          : 'This device keeps its view and settings to itself. Your notes still sync.'}
      </small>
    </div>
  )
}

export function AppearanceSettings({ session, values, update }: Own & { session: Session }) {
  const themeLabel = useId()
  const fontSizeLabel = useId()
  const widthLabel = useId()
  const toneLabel = useId()
  return (
    <>
      <label data-setting-id="theme">
        <span id={themeLabel}>Theme</span>
        <Select
          aria-labelledby={themeLabel}
          value={values.theme ?? session.theme}
          options={themes}
          onChange={(theme) => update({ theme })}
        />
      </label>
      <label data-setting-id="fontSize">
        <span id={fontSizeLabel}>Editor font size</span>
        <Select
          aria-labelledby={fontSizeLabel}
          value={values.fontSize}
          options={fontSizes}
          onChange={(fontSize) => update({ fontSize })}
        />
      </label>
      <label data-setting-id="contentWidth">
        <span id={widthLabel}>Content width</span>
        <Select
          aria-labelledby={widthLabel}
          value={values.contentWidth}
          options={widths}
          onChange={(contentWidth) => update({ contentWidth })}
        />
      </label>
      <div className="settings-row" data-setting-id="skinTone">
        <span id={toneLabel}>Emoji skin tone</span>
        <RadioGroup
          className="skin-tones"
          aria-labelledby={toneLabel}
          value={values.skinTone}
          onValueChange={(skinTone) => update({ skinTone })}
        >
          {skinTones.map(({ value, label, sample }) => (
            <Radio.Root
              key={value || 'default'}
              value={value}
              nativeButton
              render={<button type="button" />}
              aria-label={label}
              title={label}
            >
              {sample}
            </Radio.Root>
          ))}
        </RadioGroup>
      </div>
      {!demo && session.trusted && <SharedState />}
    </>
  )
}
