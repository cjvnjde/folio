import type { Failure } from './wire/shared'

// A request that the server turned down.
export class ApiError extends Error {
  readonly status: number
  // What the server answered: a Failure, or for /api/sync a SyncFailure.
  readonly body: unknown
  constructor(message: string, status: number, body?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

// The HTTP status of a request the server turned down. Undefined for
// anything else, such as a lost connection.
export function statusOf(error: unknown) {
  return error instanceof ApiError ? error.status : undefined
}

// Each browser words a lost connection in its own way, and not for its users.
const away = 'The server cannot be reached. Try again when you are online.'
const connected = <T>(answer: Promise<T>) =>
  answer.catch((error: unknown) => {
    if (error instanceof TypeError) throw new TypeError(away, { cause: error })
    if (error instanceof DOMException && error.name === 'TimeoutError')
      throw new DOMException(away, 'TimeoutError')
    throw error
  })

// Every request to the API goes through here: to this origin only, never
// from a cache, and with the header that tells the server the app itself
// is asking (see serveAPI in internal/server/server.go). The one exception
// is the address of an attachment (`assetPath` in vault.ts), which a player,
// a link or a page loads by itself.
export async function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('X-Folio', '1')
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const response = await connected(
    fetch(path, {
      ...init,
      headers,
      mode: 'same-origin',
      cache: 'no-store',
    }),
  )
  if (!response.ok) {
    const body: Partial<Failure> | null = await response.json().catch(() => null)
    throw new ApiError(
      body?.error || `Request failed (${response.status})`,
      response.status,
      body ?? undefined,
    )
  }
  return response
}

// Long enough for a poor phone connection, short enough to notice a dead one.
const patience = 120_000
const slowest = 32 * 1024 // bytes a second

// A signal that also ends the request when it takes longer than a slow
// connection needs for that many bytes.
export function limited(signal?: AbortSignal, bytes = 0) {
  const limit = AbortSignal.timeout(patience + Math.ceil(bytes / slowest) * 1000)
  return signal ? AbortSignal.any([signal, limit]) : limit
}

export async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await request(path, init)
  return response.status === 204 ? (undefined as T) : connected(response.json())
}

// The bytes of an answer. The connection can still be lost on the way.
export function bytes(response: Response) {
  return connected(response.blob())
}

// The options of a request that sends a JSON body.
export function sending(method: 'POST' | 'PUT', body: unknown, signal?: AbortSignal): RequestInit {
  return { method, body: JSON.stringify(body), signal }
}
