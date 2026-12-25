import { Modal } from '../ui/Modal'
import { GitSettings } from './GitSettings'
import { ModelSettings } from './ModelSettings'
import type { useGitStatus } from './useGitStatus'
import { demo } from '../lib/demo'
import { release } from '../lib/release'
import { Select, SelectSeveral } from '../ui/Select'
import { useTouch } from '../ui/typing'
import { languages, usualLanguages, type Language } from '../spelling/dictionaries'
import type { Session } from '../session/session'
import type { AIPreferences } from '../assistant/types'

export interface SettingsValues {
  theme?: Session['theme']
  fontSize: number
  contentWidth: 'narrow' | 'medium' | 'wide'
  revealMarkup: boolean
  invisibles: boolean
  spelling: boolean
  // The languages to check. Without a choice, the ones of the browser.
  spellingLanguages?: Language[]
  ai: AIPreferences
}

const themes: { value: Session['theme']; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]
const fontSizes = [
  { value: 0, label: 'Default' },
  ...Array.from({ length: 13 }, (_, i) => ({ value: i + 12, label: `${i + 12} px` })),
]
const widths: { value: SettingsValues['contentWidth']; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'medium', label: 'Medium' },
  { value: 'wide', label: 'Wide' },
]

export function Settings({
  session,
  values,
  onModels,
  git,
  deployed,
  pending,
  update,
  close,
}: {
  session: Session
  values: SettingsValues
  onModels: (config: Session['ai']) => void
  git: ReturnType<typeof useGitStatus>
  deployed?: string
  pending: number
  update: (change: Partial<SettingsValues>) => void
  close: () => void
}) {
  const { ai } = values
  const config = session.ai
  // Phones and tablets check the spelling themselves, with their keyboard.
  const touch = useTouch()
  const spellingLanguages = values.spellingLanguages ?? usualLanguages()
  return (
    <Modal title="Settings" close={close}>
      <div className="settings">
        <section>
          <h3>Appearance</h3>
          <label>
            Theme
            <Select
              value={values.theme ?? session.theme}
              options={themes}
              onChange={(theme) => update({ theme })}
            />
          </label>
          <label>
            Editor font size
            <Select
              value={values.fontSize}
              options={fontSizes}
              onChange={(fontSize) => update({ fontSize })}
            />
          </label>
          <label>
            Content width
            <Select
              value={values.contentWidth}
              options={widths}
              onChange={(contentWidth) => update({ contentWidth })}
            />
          </label>
          <label>
            Reveal Markdown on focus
            <input
              type="checkbox"
              role="switch"
              checked={values.revealMarkup}
              onChange={(e) => update({ revealMarkup: e.target.checked })}
            />
          </label>
          <small>Show the Markdown around the caret, such as the stars of bold text.</small>
          <label>
            Show invisible characters
            <input
              type="checkbox"
              role="switch"
              checked={values.invisibles}
              onChange={(e) => update({ invisibles: e.target.checked })}
            />
          </label>
          <small>Mark spaces, tabs, line breaks and non-breaking or zero-width spaces.</small>
          <label>
            Check spelling
            <input
              type="checkbox"
              role="switch"
              checked={values.spelling}
              onChange={(e) => update({ spelling: e.target.checked })}
            />
          </label>
          {values.spelling && !touch && (
            <label>
              Languages to check
              <SelectSeveral
                value={spellingLanguages}
                options={languages}
                placeholder="Left to the browser"
                onChange={(spellingLanguages) => update({ spellingLanguages })}
              />
            </label>
          )}
          <small>
            Underline words that may be wrong.
            {!touch && spellingLanguages.length > 0 && ' Right-click one to correct it.'}
          </small>
        </section>
        {!demo && (
          <section>
            <h3>AI</h3>
            <label>
              Enable AI features
              <input
                type="checkbox"
                role="switch"
                checked={ai.enabled}
                onChange={(e) => update({ ai: { enabled: e.target.checked } })}
              />
            </label>
            {!ai.enabled ? (
              <small>Comments stay in your vault. Nothing is sent to AI.</small>
            ) : config.configured ? (
              <ModelSettings key={config.endpoint} session={session} onSave={onModels} />
            ) : (
              <small>No AI provider is configured on the server.</small>
            )}
          </section>
        )}
        {git.status && <GitSettings {...git} status={git.status} />}
        <section className="facts">
          <div>
            Folio <span>{release}</span>
          </div>
          {deployed && (
            <>
              <div>
                Deployed <span>{deployed}</span>
              </div>
              {pending ? (
                <small>Finish syncing your changes before reloading.</small>
              ) : (
                <button className="secondary" onClick={() => location.reload()}>
                  Reload Folio
                </button>
              )}
            </>
          )}
        </section>
      </div>
    </Modal>
  )
}
