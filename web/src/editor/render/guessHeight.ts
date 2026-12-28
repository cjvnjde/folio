import { audioPath, canvasPath, linkedFile, pdfPath, picturePath } from '../../vault/fileTypes'

/**
 * About how high a block is that this device has not drawn before, or 0 if its place needs no
 * guess. The nearer this is, the less the text below moves once the block is there.
 */
export function guessHeight({
  kind,
  source,
  target = '',
}: {
  kind: string
  source: string
  target?: string
}) {
  const lines = source.trim().split('\n').length
  switch (kind) {
    case 'mermaid':
      return Math.min(432, Math.max(120, 40 * lines))
    case 'table':
      // One of the lines is below the names of the columns.
      return 40 * (lines - 1) + 14
    case 'math':
      return 60
    case 'chart':
      return 300
    case 'view':
    case 'interactive':
    case 'srcdoc':
      return 240
    case 'embed':
      return embedHeight(linkedFile(target))
    default:
      return 0
  }
}

function embedHeight(path: string) {
  // A picture says itself how large it is, and a sound takes one line.
  if (picturePath.test(path) || audioPath.test(path)) return 0
  if (canvasPath.test(path)) return 334
  return pdfPath.test(path) ? 640 : 240
}
