import { largestText } from './validation'

// What the app shows a file as, by its extension. The server has the content types of these
// files: inlineMedia in internal/server/assets.go.
export const imagePath = /\.(?:png|jpe?g|gif|webp|svg|avif)$/i
export const videoPath = /\.(?:mp4|m4v|webm|ogv|mov)$/i
export const audioPath = /\.(mp3|m4a|aac|wav|oga|ogg|flac|opus)$/i
// A video shows as a picture too: its first frame, with a button to play it.
export const picturePath = new RegExp(`${imagePath.source}|${videoPath.source}`, 'i')
/** A canvas, in the format of Excalidraw. */
export const canvasPath = /\.excalidraw$/i
/** A spreadsheet of Folio itself. Its format is in editor/sheet/sheetFile.ts. */
export const sheetPath = /\.sheet$/i
/** A web page, which shows in a frame of its own. */
export const htmlPath = /\.html?$/i
export const pdfPath = /\.pdf$/i
/**
 * Office, e-book, and notebook documents that AI reads as extracted text. The server has the
 * same list: see Formats in internal/document/document.go.
 */
export const documentPath = /\.(?:docx|xlsx|pptx|epub|ipynb)$/i
/** Those of them that show as they are made, and what each one is called. A notebook is not one yet. */
const documentKinds = { docx: 'document', xlsx: 'spreadsheet', pptx: 'presentation', epub: 'book' } as const
export type DocumentKind = (typeof documentKinds)[keyof typeof documentKinds]
export const documentKind = (path: string): DocumentKind | undefined =>
  documentKinds[/\.([a-z]+)$/i.exec(path)?.[1].toLowerCase() as keyof typeof documentKinds]
const units = { document: undefined, spreadsheet: 'sheet', presentation: 'slide', book: 'chapter' }
/** What a numbered place in a file is called. The parts of a Word file have no numbers. */
export function pageName(path: string, page?: number) {
  const kind = documentKind(path)
  const unit = kind ? units[kind] : 'page'
  return page && unit ? `${unit} ${page}` : undefined
}
/** What the server finds by its text, apart from notes: isIndexedAsset in internal/vault/pdf_index.go. */
export const searchedPath = new RegExp(`${pdfPath.source}|${documentPath.source}`, 'i')
/** The largest PDF that shows. The server reads as much: see MaxBytes in internal/pdf/pdf.go. */
export const largestPdf = 64 * 1024 ** 2
/** The largest picture that shows. */
export const largestPicture = 32 * 1024 ** 2
/** A table in a text file. */
export const tablePath = /\.(?:csv|tsv)$/i
/**
 * Text and code. The server has the same list, and sheets, which show in their own way here: see
 * TextPath in internal/vault/text.go.
 */
export const textPath = new RegExp(
  '(?:\\.(?:' +
    'txt|log|rst|tex|bib|ris|csl|org|json|jsonc|jsonl|yaml|yml|toml|xml|ini|cfg|conf|mdx|css|scss|sass|less|js|jsx|mjs|cjs|' +
    'srt|vtt|ass|ssa|' +
    'ts|tsx|mts|cts|vue|svelte|py|pyi|rb|php|go|mod|sum|rs|c|h|cc|hh|cpp|hpp|cxx|hxx|cs|java|kt|kts|swift|' +
    'm|mm|scala|sh|bash|zsh|fish|ps1|sql|lua|r|dart|ex|exs|erl|hrl|hs|clj|pl|pm|jl|groovy|zig|proto|' +
    'graphql|gql|diff|patch' +
    ')|(?:^|/)(?:makefile|dockerfile|containerfile|gemfile|rakefile))$',
  'i',
)

/** How a text file shows: as a table, or as text with colors. A very large one has no preview. */
export function textLook({ path, size }: { path: string; size: number }) {
  if (size > largestText) return
  return tablePath.test(path) ? 'table' : textPath.test(path) ? 'text' : undefined
}

/** Whether a note shows such a file when it is added, instead of a link to it. */
export const showsInNote = (path: string) =>
  [picturePath, audioPath, canvasPath, sheetPath, htmlPath, tablePath, textPath].some((type) =>
    type.test(path),
  )

/** Whether a note can show what is in such a file, or only its name. */
export const hasPreview = (file: { path: string; size: number }) =>
  pdfPath.test(file.path) ||
  (textPath.test(file.path) || tablePath.test(file.path) ? !!textLook(file) : showsInNote(file.path))

// The same types for a file picker. A phone then converts its photos to one of them.
export const pictureTypes =
  'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif,' +
  'video/mp4,video/x-m4v,video/webm,video/ogg,video/quicktime'

/** The file that a link leads to, without the part of it, such as a heading. */
export const linkedFile = (target: string) => target.split(/[?#]/, 1)[0]
