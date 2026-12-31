const gap = 8

interface Card {
  /** Where the passage is in the margin. Undefined when it is not shown. */
  y?: number
  height: number
}

/**
 * Places cards in a margin of a given height, each beside its passage or below
 * the card before it. The selected card always shows, and the cards above it
 * make room. Gives the top of each card, or null for one that is hidden.
 */
export function stackCards(cards: Card[], selected: number, space: number) {
  const chosen = cards[selected]
  const top = chosen ? Math.max(0, Math.min(chosen.y ?? 0, space - chosen.height)) : Infinity
  let bottom = 0
  return cards.map(({ y, height }, index) => {
    const start = index === selected ? top : Math.max(bottom, y ?? 0)
    const outside = y === undefined || y < -height || start >= space
    const overlaps = index < selected && start + height + gap > top
    if (index !== selected && (outside || overlaps)) return null
    bottom = start + height + gap
    return start
  })
}
