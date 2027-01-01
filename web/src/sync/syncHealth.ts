import type { Vault, VaultState } from './types'

/** What the places that show the sync of this device read and do. */
export type Sync = Pick<Vault, 'status' | 'pending' | 'online' | 'expired' | 'error' | 'flush' | 'sync'>

/** Something that doesn't pass by itself when this device has a connection again. */
export const syncFails = ({ expired, error }: Pick<VaultState, 'expired' | 'error'>) => expired || !!error

/** Whether the owner should look at it, because their changes could stay on this device. */
export const syncNeedsAttention = (sync: Pick<VaultState, 'expired' | 'error' | 'online' | 'pending'>) =>
  syncFails(sync) || (!sync.online && sync.pending > 0)

/** Saves what is typed and syncs at once. */
export async function syncNow(vault: Pick<Vault, 'flush' | 'sync'>) {
  await vault.flush()
  await vault.sync()
}
