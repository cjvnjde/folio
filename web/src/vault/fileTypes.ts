// What the app shows a file as, by its extension.
export const imagePath = /\.(?:png|jpe?g|gif|webp|svg|avif)$/i
export const videoPath = /\.(?:mp4|m4v|webm|ogv|mov)$/i
// A video shows as a picture too: its first frame, with a button to play it.
export const picturePath = new RegExp(`${imagePath.source}|${videoPath.source}`, 'i')
