/** Hands a file to the browser's own download. */
export function saveFile(name: string, content: Blob | string) {
  const link = document.createElement('a')
  link.download = name
  const url = typeof content === 'string' ? content : URL.createObjectURL(content)
  link.href = url
  // The download may still read the file after the click returns.
  if (url !== content) setTimeout(() => URL.revokeObjectURL(url), 60_000)
  link.click()
}
