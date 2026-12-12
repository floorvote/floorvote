import type { MiddlewareHandler } from 'hono'
import type { AppEnv } from '../../types'
import { discussionOn } from '../setting'

export const DISCUSSION_OFF_MESSAGE = 'Comments and member votes are turned off for this instance.'

/** Refuses the request with a 403 while team discussion is off (#1172), so nothing new is saved or shown. */
export const requireDiscussion: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!discussionOn(c.env)) return c.json({ error: DISCUSSION_OFF_MESSAGE }, 403)
  await next()
}
