/**
 * Whether this is the demo on the website: the app with sample notes, and a page that
 * answers in place of the server (see src/demo). vite.demo.ts sets it.
 */
export const demo: boolean = import.meta.env.FOLIO_DEMO === true
