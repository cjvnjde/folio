import { useId, useRef, useState, type FormEvent } from 'react'
import { saveSearchSettings, testSearch } from '../api'
import { errorMessage } from '../lib/errors'
import { PasswordInput } from '../ui/PasswordInput'
import { notify } from '../ui/Toasts'
import {
  ConnectionActions,
  Failed,
  handleFormEscape,
  RemoveKey,
  TestStatusLine,
  useTest,
} from './connections'
import type { SearchPart } from './SearchSettings'

/** Whether there is a search for papers, and its keys. */
export function PaperSearchSettings({ config, settings, apply }: SearchPart) {
  const openAlexField = useId()
  const s2Field = useId()
  const [open, setOpen] = useState(false)
  const [openAlexKey, setOpenAlexKey] = useState('')
  const [s2Key, setS2Key] = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const test = useTest('result')
  const opener = useRef<HTMLButtonElement>(null)

  const typed = openAlexKey.trim() !== '' || s2Key.trim() !== ''
  // An error is in the form if there is one, and otherwise below the control that failed.
  const form = settings.papersEnabled && config.canManage && open
  const keys = () => ({
    openAlexKey: openAlexKey.trim() || undefined,
    semanticScholarKey: s2Key.trim() || undefined,
  })

  function clear() {
    setOpenAlexKey('')
    setS2Key('')
    setPassword('')
    test.clear()
  }

  function cancel() {
    clear()
    setError('')
    setOpen(false)
    opener.current?.focus()
  }

  async function toggle(papersEnabled: boolean) {
    setError('')
    setSaving(true)
    try {
      apply(await saveSearchSettings({ papersEnabled }))
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      apply(await saveSearchSettings({ ...keys(), password: password || undefined }))
      clear()
      notify('Saved paper search keys')
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function removeKey(key: 'clearOpenAlexKey' | 'clearS2Key') {
    setError('')
    try {
      apply(await saveSearchSettings({ [key]: true }))
      test.clear()
      notify('Removed the key')
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  async function runTest() {
    setError('')
    await test.run(() => testSearch({ kind: 'papers', ...keys() }))
  }

  return (
    <div className="settings-part" data-setting-id="search-papers">
      <div className="settings-caption">Academic papers</div>
      <div className="settings-item">
        <label>
          Search scientific papers
          <input
            type="checkbox"
            role="switch"
            checked={settings.papersEnabled}
            disabled={!config.canManage || settings.webKillSwitch || saving}
            onChange={(e) => void toggle(e.target.checked)}
          />
        </label>
        <small>
          Uses OpenAlex, Crossref, PubMed, and arXiv (HTML-first with automatic PDF fallback). Works without
          keys.
        </small>
      </div>

      {!form && <Failed error={error} />}

      {settings.papersEnabled && config.canManage && (
        <div className="settings-item">
          {settings.papersIssue && <div className="conn-notice is-warn">{settings.papersIssue}</div>}
          <div className="search-inline-row">
            <small>
              Optional API keys
              {settings.papersOpenAlexEnv || settings.papersOpenAlexKey ? ' · OpenAlex set' : ''}
              {settings.papersS2Key ? ' · Semantic Scholar set' : ''}
            </small>
            <button ref={opener} type="button" className="conn-link" onClick={() => setOpen((v) => !v)}>
              {open ? 'Hide' : 'Configure'}
            </button>
          </div>
          {form && (
            <form
              className="search-subfields"
              onSubmit={(e) => void save(e)}
              onKeyDown={(e) => handleFormEscape(e, cancel)}
            >
              <div className="conn-grid">
                <div className="conn-field">
                  <span className="conn-field-head">
                    <label htmlFor={openAlexField}>
                      OpenAlex API key {settings.papersOpenAlexEnv ? '(from server)' : '(optional)'}
                    </label>
                    {settings.papersOpenAlexKey && !settings.papersOpenAlexEnv && (
                      <RemoveKey of="OpenAlex API key" remove={() => removeKey('clearOpenAlexKey')} />
                    )}
                  </span>
                  <PasswordInput
                    id={openAlexField}
                    aria-label="OpenAlex API key"
                    toggleLabel="OpenAlex API key"
                    autoComplete="new-password"
                    disabled={settings.papersOpenAlexEnv}
                    placeholder={
                      settings.papersOpenAlexEnv
                        ? 'Set in server environment'
                        : settings.papersOpenAlexKey
                          ? '•••••••• (saved)'
                          : 'Raises limit ~100 → 1,000/day'
                    }
                    value={openAlexKey}
                    onChange={(e) => {
                      setOpenAlexKey(e.target.value)
                      test.clear()
                    }}
                  />
                </div>
                <div className="conn-field">
                  <span className="conn-field-head">
                    <label htmlFor={s2Field}>Semantic Scholar key (optional)</label>
                    {settings.papersS2Key && (
                      <RemoveKey of="Semantic Scholar key" remove={() => removeKey('clearS2Key')} />
                    )}
                  </span>
                  <PasswordInput
                    id={s2Field}
                    aria-label="Semantic Scholar API key"
                    toggleLabel="Semantic Scholar API key"
                    autoComplete="new-password"
                    placeholder={settings.papersS2Key ? '•••••••• (saved)' : 'Adds TLDRs & fresher preprints'}
                    value={s2Key}
                    onChange={(e) => {
                      setS2Key(e.target.value)
                      test.clear()
                    }}
                  />
                </div>
              </div>
              {typed && (
                <label className="conn-field">
                  Folio password
                  <PasswordInput
                    aria-label="Folio password for paper keys"
                    toggleLabel="Folio password"
                    autoComplete="current-password"
                    placeholder="Required to save API keys"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </label>
              )}
              <Failed error={error} />
              <TestStatusLine state={test.state} />
              <ConnectionActions
                saving={saving}
                saveDisabled={!typed}
                saveLabel="Save keys"
                savingLabel="Saving…"
                onCancel={cancel}
                testing={test.testing}
                onTest={() => void runTest()}
              />
            </form>
          )}
        </div>
      )}
    </div>
  )
}
