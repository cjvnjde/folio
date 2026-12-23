import { statusOf } from '../api'
import { errorMessage } from '../lib/errors'
import { outOfSpace } from './storage'

/** How the contact with the server goes, and whether this device can save. */
export class Health {
  online = navigator.onLine
  /** The owner has to sign in again before anything can sync. */
  expired = false
  /** The vault is not here yet, not even an older state of it. */
  loading = true
  /** The server confirmed at least once what this page shows. */
  checked = false
  /** Why the last sync failed. */
  error = ''
  /** Why an edit is not saved on this device. */
  storageError = ''
  storageFull = false
  // What still runs after the page is gone fails, and nobody needs to know.
  muted = false

  constructor(private readonly changed: () => void) {}

  /** Whether the server can be asked. */
  get reachable() {
    return this.online && !this.expired
  }

  /** The server answered this device. */
  reached() {
    this.online = true
    this.expired = false
  }

  saved() {
    this.storageError = ''
    this.storageFull = false
  }

  notSaved = (error: unknown) => {
    this.storageFull = outOfSpace(error)
    this.storageError = `${errorMessage(error)} Export pending work before leaving this page.`
    this.changed()
  }

  disconnected = () => {
    this.online = false
    this.changed()
  }

  failed = (error: unknown) => {
    if (this.muted) return
    if (outOfSpace(error)) return this.notSaved(error)
    if (statusOf(error) === 401) this.expired = true
    else if (unreachable(error)) this.online = false
    this.error = this.reachable ? errorMessage(error) : ''
    this.changed()
  }
}

function unreachable(error: unknown) {
  return (
    !navigator.onLine ||
    [502, 503, 504].includes(Number(statusOf(error))) ||
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === 'TimeoutError')
  )
}

interface Work {
  trusted: boolean
  /** The open note has words that are not on this device yet. */
  unsaved: boolean
  /** How many changes the server doesn't have. */
  pending: number
  /** Changes the server does not take. */
  blocked: boolean
  syncing: boolean
  failed: boolean
}

/** The one line about all this. What needs the owner most comes first. */
export function statusLabel(health: Health, work: Work) {
  if (health.storageFull) return 'Storage full'
  if (health.storageError) return 'Not saved'
  if (work.unsaved) return 'Saving locally'
  if (health.expired) return 'Sign in to sync'
  if (!health.online) return work.pending ? `Offline · ${work.pending} pending` : 'Offline'
  if (work.syncing || health.loading) return 'Syncing'
  if (work.blocked) return 'Needs recovery'
  if (work.failed) return 'Sync failed'
  if (work.pending) return work.trusted ? 'Saved on device' : `${work.pending} pending`
  return health.checked ? 'Synced' : 'Connecting'
}
