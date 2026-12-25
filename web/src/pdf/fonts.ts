import code from '@expo-google-fonts/jetbrains-mono/400Regular/JetBrainsMono_400Regular.ttf?url'
import regular from '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf?url'
import italic from '@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf?url'
import bold from '@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf?url'
import boldItalic from '@expo-google-fonts/inter/600SemiBold_Italic/Inter_600SemiBold_Italic.ttf?url'

// A PDF carries its fonts, and a page can't read those of the device. So a PDF has its own, and
// the note is laid out with them too. The names are not those of fonts that a device may have.

/** One style of a font. */
export interface Face {
  family: string
  weight: number
  italic: boolean
}
export interface Font extends Face {
  bytes: Uint8Array<ArrayBuffer>
}

const files: (Face & { url: string })[] = [
  { family: 'Folio Text', weight: 400, italic: false, url: regular },
  { family: 'Folio Text', weight: 400, italic: true, url: italic },
  { family: 'Folio Text', weight: 600, italic: false, url: bold },
  { family: 'Folio Text', weight: 600, italic: true, url: boldItalic },
  { family: 'Folio Code', weight: 400, italic: false, url: code },
]

// The same fonts as the styles of KaTeX load, in the only format that a PDF can take.
const math = import.meta.glob<string>('/node_modules/katex/dist/fonts/*.ttf', {
  query: '?url',
  import: 'default',
  eager: true,
})
for (const [path, url] of Object.entries(math)) {
  const [, family, style] = /([^/]+)-(\w+)\.ttf$/.exec(path)!
  files.push({
    family,
    weight: style.startsWith('Bold') ? 700 : 400,
    italic: style.endsWith('Italic'),
    url,
  })
}

const isSame = (a: Face, b: Face) => a.family === b.family && a.weight === b.weight && a.italic === b.italic

/** Loads fonts by their names. One that is not there is left out. */
export async function loadFonts(faces: Face[]) {
  const wanted = files.filter((file) => faces.some((face) => isSame(face, file)))
  return Promise.all(
    wanted.map(async ({ url, ...face }): Promise<Font> => {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`Could not load a font for the PDF (${response.status})`)
      return { ...face, bytes: new Uint8Array(await response.arrayBuffer()) }
    }),
  )
}

/** The fonts of everything but equations. */
export const textFaces: Face[] = files.filter(({ family }) => family.startsWith('Folio'))

/** The fonts that the equations in an element use. */
export function mathFaces(host: HTMLElement) {
  const found: Face[] = []
  for (const element of host.querySelectorAll('.katex-html, .katex-html *')) {
    if (![...element.childNodes].some((node) => node instanceof Text && node.data.trim())) continue
    const { fontFamily, fontWeight, fontStyle } = getComputedStyle(element)
    const face = {
      family: fontFamily.split(',')[0].replace(/['"]/g, '').trim(),
      weight: Number(fontWeight) >= 600 ? 700 : 400,
      italic: fontStyle === 'italic',
    }
    if (!found.some((one) => isSame(one, face))) found.push(face)
  }
  return found
}

/** Lets the page use fonts, until the signal. */
export async function showFonts(fonts: Font[], signal: AbortSignal) {
  const faces = fonts.map(
    ({ family, weight, italic, bytes }) =>
      new FontFace(family, bytes, { weight: String(weight), style: italic ? 'italic' : 'normal' }),
  )
  await Promise.all(faces.map((face) => face.load()))
  signal.throwIfAborted()
  for (const face of faces) document.fonts.add(face)
  signal.addEventListener('abort', () => faces.forEach((face) => document.fonts.delete(face)), {
    once: true,
  })
}
