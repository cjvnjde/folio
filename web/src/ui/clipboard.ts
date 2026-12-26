import { notify } from './Toasts'

// Copy text from anywhere in the app. False when the browser didn't allow it. A
// button can show itself that it worked. A menu is gone by then and has a message.
export async function copyText(text: string, onError: (message: string) => void, done?: string) {
  try {
    await navigator.clipboard.writeText(text)
    if (done) notify(done)
    return true
  } catch {
    onError('Could not copy. Allow clipboard access and try again.')
    return false
  }
}

// The clipboard takes only PNG, so any other picture is drawn again as one.
async function png({ src, width, height }: HTMLImageElement) {
  const image = new Image()
  // Pictures from other sites can be read only where the site allows it.
  image.crossOrigin = 'anonymous'
  image.referrerPolicy = 'no-referrer'
  image.src = src
  await image.decode()
  // An SVG doesn't always have a size of its own.
  const canvas = new OffscreenCanvas(image.naturalWidth || width, image.naturalHeight || height)
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvas.convertToBlob({ type: 'image/png' })
}

export async function copyImage(image: HTMLImageElement, onError: (message: string) => void) {
  const data = png(image)
  try {
    // Safari allows this only right after the click, so the picture comes later.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': data })])
    notify('Image copied')
  } catch {
    onError(
      await data.then(
        () => 'Could not copy. Allow clipboard access and try again.',
        () => 'Could not copy this image. Its site may not allow it.',
      ),
    )
  }
}
