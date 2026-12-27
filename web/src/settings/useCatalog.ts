import { useEffect, useEffectEvent, useState } from 'react'
import { getModels, type AIConfig, type AvailableModel } from '../api'
import { errorMessage } from '../lib/errors'
import type { Session } from '../session/session'
import { getPrivate, putPrivate } from '../sync/storage'
import { useStableCallback } from '../ui/useStableCallback'
import { lists } from './models'

/** The provider's models as they were last loaded, kept on a trusted device. */
interface Stored {
  models: AvailableModel[]
  fetched: number
}
export interface Catalog extends Partial<Stored> {
  loading: boolean
  error: string
  /** Asks the provider again. */
  load: () => Promise<void>
}

/** All models of the provider. They load at once if this device has no list with every model that is on. */
export function useCatalog(session: Session, onConfig: (config: AIConfig) => void): Catalog {
  const key = 'provider-models:' + session.ai.endpoint
  const [stored, setStored] = useState<Stored>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = useStableCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const { models, config } = await getModels()
      const next = { models, fetched: Date.now() }
      setStored(next)
      if (session.trusted) void putPrivate(session, key, next).catch(() => {})
      onConfig(config)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setLoading(false)
    }
  })
  const start = useEffectEvent(async (isHere: () => boolean) => {
    const found = session.trusted ? await getPrivate<Stored>(session, key).catch(() => undefined) : undefined
    if (!isHere()) return
    if (!found?.models.length || !lists(found.models, session.ai)) return load()
    setStored(found)
    setLoading(false)
  })
  useEffect(() => {
    let here = true
    void start(() => here)
    return () => {
      here = false
    }
  }, [])
  return { ...stored, loading, error, load }
}
