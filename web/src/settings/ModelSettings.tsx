import { useState } from 'react'
import { createPortal } from 'react-dom'
import { saveModels, type AIConfig, type ModelSettings as Choices } from '../api'
import { errorMessage } from '../lib/errors'
import type { Session } from '../session/session'
import { notify } from '../ui/Toasts'
import { useExit } from '../ui/useExit'
import { ChatModelDetails, RoleFields, ThinkingLevel } from './ChatModel'
import { ModelGroup } from './ModelGroup'
import { available, chat, choicesOf, decisions, pictures, roles, same, voice, words } from './models'
import { useCatalog } from './useCatalog'
import './model-settings.css'

/** The models that are on, by what they are for, and a way to add others. Nothing counts before it is saved. */
export function ModelSettings({ session, onSave }: { session: Session; onSave: (config: AIConfig) => void }) {
  const catalog = useCatalog(session, onSave)
  const saved = choicesOf(session.ai)
  const [draft, setDraft] = useState<Choices>()
  // Canceling starts again with closed rows and empty fields.
  const [round, setRound] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fields, setFields] = useState<HTMLFieldSetElement | null>(null)
  const { models, problems } = catalog
  const unreachable = problems?.length ? new Set(problems.map((p) => p.id)) : undefined
  // Reachable providers refuse what they no longer have; keep models of temporarily offline providers.
  const offered = (choices: Choices) => (models ? available(models, choices, unreachable) : choices)
  const choices = draft ? offered(draft) : saved
  const changed = !same(choices, saved)

  async function save() {
    setSaving(true)
    setError('')
    try {
      onSave(await saveModels(choices))
      setDraft(undefined)
      notify('Models saved')
    } catch (failure) {
      setError(errorMessage(failure))
      // The provider may have other models by now.
      void catalog.load()
    } finally {
      setSaving(false)
    }
  }

  const change = (next: Choices) => {
    setDraft(next)
    setError('')
  }
  const shared = { choices, change, catalog, endpoint: session.ai.endpoint, providers: session.ai.providers }
  const one = (id: string) => ({ id, choices, change, model: models?.find((model) => model.id === id) })
  return (
    <fieldset className="model-settings" disabled={saving} ref={setFields}>
      {!!problems?.length && (
        <div role="status" className="conn-notice is-warn">
          Could not load models from {problems.map((p) => p.name).join(', ')}. Their saved models are kept.
        </div>
      )}
      <ModelGroup
        key={round}
        {...shared}
        use={chat}
        settingId="models-chat"
        row={(id) => <ThinkingLevel {...one(id)} />}
        more={(id) => <ChatModelDetails {...one(id)} />}
      >
        {chat.on(choices).length > 0 && (
          <div className="model-roles">
            <div className="settings-caption">Roles</div>
            {roles.map((role) => (
              <RoleFields key={role} {...{ role, choices, change, providers: session.ai.providers }} />
            ))}
          </div>
        )}
      </ModelGroup>
      <ModelGroup {...shared} use={pictures} settingId="models-pictures" />
      <ModelGroup {...shared} use={voice} settingId="models-voice" />
      <ModelGroup
        {...shared}
        use={decisions}
        settingId="models-decisions"
        row={(id) => {
          const entry = models?.find((model) => model.id === id)
          if (!entry) return null
          return (
            <span className={`model-kind${entry.decision ? ' is-native' : ''}`}>
              {entry.decision ? 'Native' : 'Emulated'}
            </span>
          )
        }}
      >
        <small className="muted">
          Optional. Reranks search results, checks that cited quotes support their claims, auto-loads matching
          skills, and lets the assistant screen notes in bulk.
        </small>
      </ModelGroup>
      <ModelGroup {...shared} use={words} settingId="models-words">
        <small className="muted">
          They come after a pause, and Tab takes them. The text around the caret goes to the model each time.
        </small>
      </ModelGroup>
      <SaveBar
        shown={changed}
        page={fields?.closest('.dialog-body')}
        note={
          offered(saved) !== saved ? 'Models that your provider no longer has are left out' : 'Not saved yet'
        }
        error={error}
        saving={saving}
        cancel={() => {
          setDraft(undefined)
          setError('')
          setRound(round + 1)
        }}
        save={() => void save()}
      />
    </fieldset>
  )
}

/** Stays at the end of the window as long as something is not saved. */
function SaveBar({
  shown,
  page,
  note,
  error,
  saving,
  cancel,
  save,
}: {
  shown: boolean
  page?: Element | null
  note: string
  error: string
  saving: boolean
  cancel: () => void
  save: () => void
}) {
  const bar = useExit(shown || null)
  if (!bar.shown) return null
  const content = (
    <div className="model-save" ref={bar.ref} inert={bar.inert}>
      {error ? <span role="alert">{error}</span> : <span role="status">{note}</span>}
      <button type="button" disabled={saving} onClick={cancel}>
        Cancel
      </button>
      <button type="button" className="primary" disabled={saving} onClick={save}>
        {saving ? 'Saving…' : 'Save models'}
      </button>
    </div>
  )
  return page ? createPortal(content, page) : content
}
