import type { ThreadLine } from './groupingLine'

/** One item of a bill's comment thread: a comment, or a run of consecutive activity lines. */
export type ThreadItem<C extends { id: string }> =
  | { kind: 'comment'; comment: C }
  | { kind: 'activity'; lines: ThreadLine[] }

/**
 * The thread's items in page order. Activity placed before a comment, or after
 * the last one, is a single run however many lines it has, so the page can set
 * one rule between each pair of adjacent items and none inside a run.
 */
export function threadItems<C extends { id: string }>(
  comments: readonly C[],
  thread: { before: Map<string, ThreadLine[]>; after: ThreadLine[] },
): ThreadItem<C>[] {
  const items: ThreadItem<C>[] = []
  const run = (lines: ThreadLine[] | undefined) => { if (lines && lines.length > 0) items.push({ kind: 'activity', lines }) }
  for (const comment of comments) {
    run(thread.before.get(comment.id))
    items.push({ kind: 'comment', comment })
  }
  run(thread.after)
  return items
}
