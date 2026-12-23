import { basename, dirname } from '../vault/paths'
import type { Entry } from '../api'
import type { VaultActions } from './types'

/** Makes a copy of an attachment, also of one that is not on the server yet. */
export async function copyAsset(
  { assetURL, upload }: Pick<VaultActions, 'assetURL' | 'upload'>,
  source: Entry,
  path: string,
) {
  const response = await fetch(await assetURL(source.id))
  if (!response.ok) throw new Error(`Could not read ${source.path}.`)
  const blob = await response.blob()
  return upload(new window.File([blob], basename(path), { type: blob.type }), dirname(path))
}
