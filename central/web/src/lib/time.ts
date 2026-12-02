/** Absolute time for a title/tooltip, so hovering the relative text still gives the exact moment. */
export function absolute(iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString() : ''
}

/** "just now" / "N min ago" / "N hours ago" / "N days ago", readable without timestamp math. */
export function relative(iso: string | null | undefined): string {
  if (!iso) return '—'
  const minutes = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.floor(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}
