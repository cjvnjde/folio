/**
 * An amount in US dollars as the owner reads it, or nothing when no price is known. It
 * is "about" that when it comes from a list of prices and not from the provider.
 */
export function money({ cost, exact, atLeast }: { cost: number; exact?: boolean; atLeast?: boolean }) {
  if (!cost && atLeast) return ''
  const digits = cost >= 0.1 || !cost ? 2 : 3
  const amount = cost && cost < 0.001 ? 'under $0.001' : `$${cost.toFixed(digits)}`
  if (atLeast) return `at least ${amount}`
  return exact || amount.startsWith('under') ? amount : `about ${amount}`
}
