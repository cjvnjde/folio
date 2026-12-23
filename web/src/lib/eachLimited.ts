/**
 * Runs a task for each item, at most four at a time. When one fails, the rest
 * is left alone, so that a retry does not compete with it.
 */
export async function eachLimited<T>(items: T[], run: (item: T) => Promise<void>) {
  let next = 0,
    failed = false
  const worker = async () => {
    while (!failed && next < items.length) {
      try {
        await run(items[next++])
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker))
}
