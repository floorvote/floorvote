import { Hono } from 'hono'
import { requireAuth } from '../middleware/auth'
import { senderFor, resolveAssocName } from '../lib/email'
import { renderFeedbackEmail } from '../lib/feedbackEmail'
import { describeSendFailure } from '../lib/emailErrors'
import { validEmailList } from '../../../shared/operator'
import { getDb } from '../db/client'
import type { AppEnv } from '../types'
import { errorText } from '../../../shared/errorText'
import { checkRateLimit } from '../../../shared/rateLimit'

const MAX_PAGE_URL_LENGTH = 2048

const feedbackRouter = new Hono<AppEnv>()

feedbackRouter.use('*', requireAuth)

feedbackRouter.post('/', async (c) => {
  const body = await c.req.json<{ message?: string; pageUrl?: string }>().catch(() => ({} as { message?: string; pageUrl?: string }))
  if (!body.message || typeof body.message !== 'string' || !body.message.trim()) {
    return c.json({ error: 'message is required' }, 400)
  }
  if (new TextEncoder().encode(body.message).length > 20_480) {
    return c.json({ error: 'Message too long (max 20 KB)' }, 400)
  }

  if (body.pageUrl !== undefined && typeof body.pageUrl !== 'string') {
    return c.json({ error: 'pageUrl must be a string' }, 400)
  }
  // The web app sends the page's full address, which a filtered list can make long, so a long
  // one is cut rather than refused.
  const pageUrl = body.pageUrl?.slice(0, MAX_PAGE_URL_LENGTH)

  const user = c.get('user')

  // Every feedback email goes to the operator's inboxes through the shared
  // provider, so one member, and the instance as a whole, get a limit each.
  // Same Workers Rate Limiting binding as sign-in (LOGIN_RATE_LIMITER), which
  // fails open when an instance has not bound it.
  if (!(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, `feedback:${user.id}`))
    || !(await checkRateLimit(c.env.LOGIN_RATE_LIMITER, 'feedback-instance'))) {
    return c.json({ error: 'Too many feedback messages. Please wait a minute and try again.' }, 429)
  }

  try {
    const recipients = validEmailList(c.env.OPERATOR_CONTACT_EMAILS, 'OPERATOR_CONTACT_EMAILS')
    if (recipients.length === 0) {
      throw new Error('Feedback not configured — OPERATOR_CONTACT_EMAILS is empty or has no valid address')
    }
    const { subject, html } = renderFeedbackEmail({
      fromEmail: user.email,
      message: body.message.trim(),
      pageUrl,
      appUrl: c.env.APP_URL,
      assocName: await resolveAssocName(c.env, getDb(c.env.DB)),
    })
    // Operator mail: the sender falls back, never counts it toward email health
    // (so no db), and sends on a demo too.
    const r = await senderFor(c.env).send({ purpose: 'operator', to: recipients, subject, html })
    if (!r.ok) throw new Error(describeSendFailure(r))
  } catch (err) {
    console.error('feedback send failed:', errorText(err), err)
    return c.json({ error: 'Failed to send feedback' }, 500)
  }

  return c.json({ ok: true })
})

export { feedbackRouter }
