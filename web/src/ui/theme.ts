export function showTheme(dark: boolean) {
  const root = document.documentElement
  root.dataset.theme = dark ? 'dark' : 'light'
  // The browser's bars and the installed app's status bar match the page.
  const color = getComputedStyle(root).getPropertyValue('--bg').trim()
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
    meta.content = color
  // The bar below the installed app has the color of the linked manifest. The
  // phone updates the app some time after the link changes.
  const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')
  const href = dark ? '/manifest-dark.webmanifest' : '/manifest.webmanifest'
  if (manifest && manifest.getAttribute('href') !== href) manifest.setAttribute('href', href)
}

// The sign-in page has no preferences to read, so it opens in the theme that
// was chosen last on this device, and follows the system when none was.
const chosen = 'folio.theme'
export function rememberTheme(theme: 'light' | 'dark' | 'system') {
  try {
    if (theme === 'system') localStorage.removeItem(chosen)
    else localStorage.setItem(chosen, theme)
  } catch {
    // Without storage the sign-in page follows the system.
  }
}
export function chosenTheme() {
  try {
    return localStorage.getItem(chosen)
  } catch {
    return null
  }
}
