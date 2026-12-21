import { Modal } from './Dialogs'
import { ModelSettings } from './ModelSettings'
import { release } from './release'
import type { AIPreferences, Session } from './types'

export interface SettingsValues {
  theme?: Session['theme']
  fontSize: number
  contentWidth: 'narrow' | 'medium' | 'wide'
  revealMarkup: boolean
  invisibles: boolean
  ai: AIPreferences
}

export function Settings({
  session,
  values,
  onModels,
  deployed,
  pending,
  update,
  close,
}: {
  session: Session
  values: SettingsValues
  onModels: (config: Session['ai']) => void
  deployed?: string
  pending: number
  update: (change: Partial<SettingsValues>) => void
  close: () => void
}) {
  const { ai } = values
  const config = session.ai
  return (
    <Modal title="Settings" close={close}>
      <div className="settings">
        <section>
          <h3>Appearance</h3>
          <label>
            Theme
            <select
              value={values.theme ?? session.theme}
              onChange={(e) => update({ theme: e.target.value as Session['theme'] })}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <label>
            Editor font size
            <select value={values.fontSize} onChange={(e) => update({ fontSize: Number(e.target.value) })}>
              <option value={0}>Default</option>
              {Array.from({ length: 13 }, (_, i) => i + 12).map((size) => (
                <option value={size} key={size}>
                  {size} px
                </option>
              ))}
            </select>
          </label>
          <label>
            Content width
            <select
              value={values.contentWidth}
              onChange={(e) => update({ contentWidth: e.target.value as SettingsValues['contentWidth'] })}
            >
              <option value="narrow">Narrow</option>
              <option value="medium">Medium</option>
              <option value="wide">Wide</option>
            </select>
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
          <small>Click a table cell to edit it. Switch to Source to see the full Markdown.</small>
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
        </section>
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
        <section className="release">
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
