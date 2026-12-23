/**
 * How long to wait after a number of failures in a row: twice as long each
 * time, up to a minute. It varies, so that devices don't all come back at once.
 */
export const retryDelay = (failures: number) =>
  Math.min(60_000, 1000 * 2 ** (failures - 1)) * (0.75 + Math.random() / 2)
