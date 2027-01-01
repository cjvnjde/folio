import { useEffect, useState } from 'react'
import {
  getSearchStatus,
  type AIConfig,
  type SearchIndexStatus,
  type SearchSettingsView,
  type SearchStatusResponse,
} from '../api'
import { errorMessage } from '../lib/errors'
import type { Session } from '../session/session'
import { useStableCallback } from '../ui/useStableCallback'
import { Failed } from './connections'
import { PaperSearchSettings } from './PaperSearchSettings'
import { useCatalog } from './useCatalog'
import { VaultSearchSettings } from './VaultSearchSettings'
import { WebSearchSettings } from './WebSearchSettings'
import './connections.css'
import './search-settings.css'

/** What each part of the page gets. It saves its own settings. */
export interface SearchPart {
  config: AIConfig
  settings: SearchSettingsView
  apply: (saved: SearchStatusResponse) => void
}

/** Where AI searches: the web, papers and the own notes. */
export function SearchSettings({
  session,
  onSave,
}: {
  session: Session
  onSave: (config: AIConfig) => void
}) {
  const config = session.ai
  const catalog = useCatalog(session, onSave)
  const [settings, setSettings] = useState<SearchSettingsView>(
    () => config.search ?? { webBackend: 'auto', papersEnabled: true },
  )
  const [index, setIndex] = useState<SearchIndexStatus>()
  const [error, setError] = useState('')

  const apply = useStableCallback((saved: SearchStatusResponse) => {
    setSettings(saved.settings)
    setIndex(saved.index)
    if (saved.config) onSave(saved.config)
  })

  useEffect(() => {
    const controller = new AbortController()
    getSearchStatus(controller.signal).then(
      (saved) => {
        if (!controller.signal.aborted) apply(saved)
      },
      (failure) => {
        if (!controller.signal.aborted) setError(errorMessage(failure))
      },
    )
    return () => controller.abort()
  }, [apply])

  const part = { config, settings, apply }
  return (
    <div className="conn-page">
      <Failed error={error} />
      <WebSearchSettings {...part} />
      <PaperSearchSettings {...part} />
      <VaultSearchSettings {...part} {...{ index, setIndex, catalog }} />
    </div>
  )
}
