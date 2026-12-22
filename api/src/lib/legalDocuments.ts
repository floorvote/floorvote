import type { Context } from 'hono'
import type { AppEnv } from '../types'

// Only the document page needs the Markdown. Login, sidebar and acceptance
// use the hashes to discover the links appropriate to this audience.
export async function legalDocuments(c: Context<AppEnv>, member: boolean) {
  c.header('Cache-Control', 'private, no-store')
  const document = c.req.query('document')
  const current = c.env.DEMO_MODE === 'true' ? null : await c.env.DB.prepare(`
    SELECT CASE WHEN ?1 OR terms_public THEN terms_hash END AS termsHash,
           CASE WHEN ?1 OR privacy_public THEN privacy_hash END AS privacyHash
    FROM legal_publications WHERE terms_updated = ?2 ORDER BY id DESC LIMIT 1
  `).bind(Number(member), c.env.LEGAL_TERMS_UPDATED || '').first<{ termsHash: string | null; privacyHash: string | null }>()
  if (!document) return c.json({
    termsHash: current?.termsHash ?? null,
    privacyHash: current?.privacyHash ?? null,
    termsUpdated: member ? c.env.LEGAL_TERMS_UPDATED || null : null,
  })
  const hash = document === 'terms' ? current?.termsHash
    : document === 'privacy' ? current?.privacyHash : null
  if (!hash) return c.json({ error: 'Document unavailable' }, 404)
  const revision = c.req.query('revision')
  if (revision && revision !== hash) return c.json({ error: 'Document changed' }, 409)
  const row = await c.env.DB.prepare('SELECT content FROM legal_revisions WHERE hash = ?')
    .bind(hash).first<{ content: string }>()
  if (!row) return c.json({ error: 'Document unavailable' }, 503)
  return c.json(row)
}
