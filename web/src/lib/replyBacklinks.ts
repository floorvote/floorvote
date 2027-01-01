/** A later comment that quotes an earlier one (#1345). */
export type Backlink = { commentId: string; userId: string; userName: string }

/** The comment ids a comment's HTML quotes, in order, each once. Only a blockquote carries the attribute. */
function quotedIds(html: string): string[] {
  if (!html.includes('data-comment-id')) return []
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const ids = new Set<string>()
  doc.querySelectorAll('blockquote[data-comment-id]').forEach(q => {
    const id = q.getAttribute('data-comment-id')
    if (id) ids.add(id)
  })
  return [...ids]
}

/**
 * For each comment that later comments quote, who replied (#1345): derived from
 * the loaded comments, in their posted order (the order given), with nothing
 * stored. A person who quoted the comment more than once is listed once, at
 * their latest reply. Authors who quote themselves are listed. A companion
 * group's comments are all in the one list, so a quote across the group counts.
 */
export function replyBacklinks(comments: { id: string; userId: string; userName: string; content: string }[]): Map<string, Backlink[]> {
  const byTarget = new Map<string, Map<string, Backlink>>()
  for (const c of comments) {
    for (const target of quotedIds(c.content)) {
      if (target === c.id) continue
      let repliers = byTarget.get(target)
      if (!repliers) byTarget.set(target, repliers = new Map())
      repliers.delete(c.userId) // re-adding moves a repeat replier to their latest reply
      repliers.set(c.userId, { commentId: c.id, userId: c.userId, userName: c.userName })
    }
  }
  return new Map([...byTarget].map(([id, repliers]) => [id, [...repliers.values()]]))
}
