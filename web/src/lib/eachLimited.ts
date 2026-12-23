/** Runs a task for each item, at most four at a time. */
export async function eachLimited<T>(items: T[], run: (item: T) => Promise<void>) {
  let index = 0
  const workers = async () => {
    while (index < items.length) await run(items[index++])
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, workers))
}
