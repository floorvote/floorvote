/** A state's name for a chamber, from the code a provider gives (S, upper, H, lower, A, C, J); an unknown code stands as given. */
export const chamberLabel = (c?: string): string =>
  c === 'S' || c === 'upper' ? 'Senate'
  : c === 'H' || c === 'lower' ? 'House'
  : c === 'A' ? 'Assembly'
  : c === 'C' ? 'Council'
  : c === 'J' ? 'Joint'
  : c ?? ''
