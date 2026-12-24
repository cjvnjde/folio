// What the app shows a file as, by its extension.
export const imagePath = /\.(?:png|jpe?g|gif|webp|svg|avif)$/i
export const videoPath = /\.(?:mp4|m4v|webm|ogv|mov)$/i
export const audioPath = /\.(mp3|m4a|aac|wav|oga|ogg|flac|opus)$/i
// A video shows as a picture too: its first frame, with a button to play it.
export const picturePath = new RegExp(`${imagePath.source}|${videoPath.source}`, 'i')
/** A canvas, in the format of Excalidraw. */
export const canvasPath = /\.excalidraw$/i
// The same types for a file picker. A phone then converts its photos to one of them.
export const pictureTypes =
  'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif,' +
  'video/mp4,video/x-m4v,video/webm,video/ogg,video/quicktime'

/** The file that a link leads to, without the part of it, such as a heading. */
export const linkedFile = (target: string) => target.split(/[?#]/, 1)[0]
