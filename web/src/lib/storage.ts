// Small settings that this browser keeps between visits, such as the width of
// a panel. Everything here is optional: a private window, full storage or a
// blocked site keeps nothing, and the app has to work the same way.

/** The text kept under a key, or null. */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** The JSON kept under a key, or null when there is none or it is damaged. Check its shape before use. */
export function readStoredJSON(key: string): unknown {
  try {
    return JSON.parse(readStored(key) ?? 'null')
  } catch {
    return null
  }
}

/** Keeps text under a key, or removes it with null. Tells whether that worked. */
export function store(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

/** The keys that start like this. */
export function storedKeys(prefix: string) {
  try {
    return Object.keys(localStorage).filter((key) => key.startsWith(prefix))
  } catch {
    return []
  }
}
