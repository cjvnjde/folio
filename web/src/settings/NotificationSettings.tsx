import { useEffect, useState } from 'react'
import { notifications, turnOffNotifications, turnOnNotifications, type Notifications } from './notifications'
import { errorMessage } from '../lib/errors'

const about: Partial<Record<Notifications, string>> = {
  install: 'Add Folio to the Home Screen and open it from there. Then you can turn them on.',
  blocked: 'Your browser blocks notifications from Folio. Allow them in its settings first.',
}

/** Whether this device tells the owner about answers while Folio is closed. */
export function NotificationSettings() {
  const [state, setState] = useState<Notifications>('impossible')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    void notifications().then(setState, () => {})
  }, [])
  if (state === 'impossible') return null
  async function change(on: boolean) {
    setBusy(true)
    setError('')
    try {
      setState(await (on ? turnOnNotifications() : turnOffNotifications()))
    } catch (failure) {
      setError(errorMessage(failure))
    }
    setBusy(false)
  }
  return (
    <div className="settings-item" data-setting-id="ai-notifications">
      <label>
        Notifications on this device
        <input
          type="checkbox"
          role="switch"
          checked={state === 'on'}
          disabled={busy || !!about[state]}
          onChange={(event) => void change(event.target.checked)}
        />
      </label>
      <small>
        {about[state] ??
          'Tells you when an answer is ready or the assistant has a question, while you are not in Folio.'}
      </small>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
