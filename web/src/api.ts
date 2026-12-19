export async function request(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('X-Folio', '1')
  if (init.body && !(init.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const response = await fetch(path, {
    ...init,
    headers,
    mode: 'same-origin',
    cache: 'no-store',
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw Object.assign(new Error(body?.error || `Request failed (${response.status})`), {
      status: response.status,
      failure: body?.failedOpId ? body : undefined,
    })
  }
  return response
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await request(path, init)
  return response.status === 204 ? (undefined as T) : response.json()
}
