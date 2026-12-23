import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Session } from '../session/session'
import { Client } from './client'
import type { Vault } from './types'

/** The vault of this session. The component renders again after every change to it. */
export function useVault(session: Session): Vault {
  const [client] = useState(() => new Client(session))
  useEffect(() => client.start(), [client])
  useEffect(() => client.renew(session), [client, session])
  return useSyncExternalStore(client.subscribe, client.snapshot)
}
