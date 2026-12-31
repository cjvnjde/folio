import { useId, useSyncExternalStore } from 'react'
import { SelectSeveral } from '../ui/Select'
import { useTouch } from '../ui/typing'
import { useStableCallback } from '../ui/useStableCallback'
import { languages, languagesToCheck } from '../spelling/dictionaries'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import { Dictionaries } from './Dictionaries'
import type { Own } from './values'

export function EditorSettings({ values, dictionaries, update }: Own & { dictionaries: OwnDictionaries }) {
  const spellingLanguagesLabel = useId()
  // Phones and tablets check the spelling themselves, with their keyboard.
  const touch = useTouch()
  const own = useSyncExternalStore(dictionaries.watch, () => dictionaries.list) ?? []
  const spellingLanguages = languagesToCheck(values.spellingLanguages, own)
  // The upload takes a while, and the choice can change meanwhile.
  const check = useStableCallback((id: string) =>
    update({ spellingLanguages: [...new Set([...spellingLanguages, id])] }),
  )
  return (
    <>
      <div className="settings-part">
        <div className="settings-item" data-setting-id="revealMarkup">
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
        </div>
        <div className="settings-item" data-setting-id="invisibles">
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
        </div>
      </div>
      <div className="settings-part">
        <div className="settings-item" data-setting-id="spelling">
          <label>
            Check spelling
            <input
              type="checkbox"
              role="switch"
              checked={values.spelling}
              onChange={(e) => update({ spelling: e.target.checked })}
            />
          </label>
          <small>
            Underline words that may be wrong.
            {!touch && spellingLanguages.length > 0 && ' Right-click one to correct it.'}
          </small>
        </div>
        {values.spelling && !touch && (
          <div className="settings-item" data-setting-id="spellingLanguages">
            <label>
              <span id={spellingLanguagesLabel}>Languages to check</span>
              <SelectSeveral
                aria-labelledby={spellingLanguagesLabel}
                value={spellingLanguages}
                options={[...languages, ...own.map(({ id, name }) => ({ value: id, label: name }))]}
                placeholder="Left to the browser"
                onChange={(spellingLanguages) => update({ spellingLanguages })}
              />
            </label>
          </div>
        )}
        {values.spelling && !touch && <Dictionaries own={dictionaries} list={own} onAdded={check} />}
      </div>
    </>
  )
}
