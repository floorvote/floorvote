import { Fragment } from 'react'
import { color, fontSize } from '../styles/tokens'

/**
 * "↓ Karen Waters, Devon Clarke, and Aaron Greer replied" under a comment that
 * later comments quoted (#1345). Each name jumps to that reply; a modified click
 * keeps the link's own behavior.
 */
export function ReplyBacklinks({ replies, onJump }: { replies: { commentId: string; userName: string }[]; onJump: (commentId: string) => void }) {
  if (replies.length === 0) return null
  return (
    <div style={{ fontSize: fontSize.sm, color: color.linkBlue, margin: '0 0 8px' }}>
      <span aria-hidden="true">↓ </span>
      {replies.map((r, i) => (
        <Fragment key={r.commentId}>
          {i > 0 && (replies.length === 2 ? ' and ' : i === replies.length - 1 ? ', and ' : ', ')}
          <a
            href={`#comment-${r.commentId}`}
            style={{ color: 'inherit', textDecoration: 'none' }}
            onClick={e => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              onJump(r.commentId)
            }}
          >{r.userName}</a>
        </Fragment>
      ))}
      {' replied'}
    </div>
  )
}
