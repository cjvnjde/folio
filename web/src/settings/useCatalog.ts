import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { getModels, type AIConfig, type AvailableModel, type ProviderProblem } from '../api'
import { errorMessage } from '../lib/errors'
import type { Session } from '../session/session'
import { getPrivate, putPrivate } from '../sync/storage'
import { useStableCallback } from '../ui/useStableCallback'
import { lists } from './models'

/** The providers' models as they were last loaded, kept on a trusted device. */
interface Stored {
  models: AvailableModel[]
  problems?: ProviderProblem[]
  fetched: number
}
export interface Catalog extends Partial<Stored> {
  loading: boolean
  error: string
  /** Asks the providers again. */
  load: () => Promise<void>
}

export function providersKey(ai: AIConfig) {
  const active = (ai.providers ?? [])
    .filter((p) => p.status === 'active')
    .map((p) => `${p.id}:${p.name}:${p.url ?? p.host}`)
    .join(',')
  return active || ai.endpoint
}

/** All models of the configured providers. They load at once if this device has no list with every model that is on. */
export function useCatalog(session: Session, onConfig: (config: AIConfig) => void): Catalog {
  const key = 'provider-models-v2:' + providersKey(session.ai)
  const [stored, setStored] = useState<Stored>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const inflight = useRef<AbortController>(undefined)
  const load = useStableCallback(async () => {
    inflight.current?.abort()
    const controller = new AbortController()
    inflight.current = controller
    setLoading(true)
    setError('')
    try {
      const { models, problems, config } = await getModels(controller.signal)
      if (controller.signal.aborted) return
      const next: Stored = { models, problems, fetched: Date.now() }
      setStored(next)
      if (session.trusted && !problems?.length) void putPrivate(session, key, next).catch(() => {})
      onConfig(config)
    } catch (failure) {
      if (controller.signal.aborted) return
      setError(errorMessage(failure))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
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
      inflight.current?.abort()
    }
  }, [])
  return { ...stored, loading, error, load }
}
