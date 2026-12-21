import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations } from '../helpers'

// 0136 clears the analyses that forced analyses left on bills an instance never tracked (#1297): a bill with
// no match type, an analysis, and no tracked bill in its companion group gets what clearing on untracking
// gives it (#1296). A pulled companion of a tracked bill keeps its analysis, and tracked bills are not touched.

type Row = {
  id: string; match_type: string | null; tenant_summary: string | null; relevance_score: number | null; tags: string
  affected_citations: string; claim_sources: string | null; ai_processed_at: string | null; last_ai_text_hash: string | null
  ai_skip_reason: string | null; ai_error: string | null; ai_heal_attempts: number; group_tags: string; priority: string | null
}

const insertSql = `INSERT INTO bills (id, bill_number, title, state, status, session, match_type, group_key, priority,
  tenant_summary, relevance_score, tags, affected_citations, claim_sources, ai_processed_at, last_ai_text_hash, ai_error, ai_heal_attempts)
  VALUES (?, ?, 't', 'NJ', 'Introduced', 's', ?, ?, ?, 'Summary', 7, '["Taxes"]', '["c1"]', '[{"a":1}]', '2026-11-01 00:00:00', 'h', 'oops', 2)`

const bill = (id: string, match: 'keyword' | 'manual' | null, group: string | null = null, priority: string | null = null) =>
  env.DB.prepare(insertSql).bind(id, id.toUpperCase(), match, group, priority)

async function rows(): Promise<Record<string, Row>> {
  const { results } = await env.DB.prepare('SELECT * FROM bills ORDER BY id').all<Row>()
  return Object.fromEntries(results.map(r => [r.id, r]))
}

const CLEARED = {
  tenant_summary: null, relevance_score: null, tags: '[]', affected_citations: '[]', claim_sources: null,
  ai_processed_at: null, last_ai_text_hash: null, ai_skip_reason: null, ai_error: null, ai_heal_attempts: 0,
}

describe('migration 0136: analyses left on bills an instance never tracked', () => {
  beforeEach(async () => {
    await resetDb()
    await applyMigrations({ before: '0136_clear_untracked_analyses' })
    await env.DB.batch([
      bill('lone', null),
      bill('kw', 'keyword'),
      bill('man', 'manual'),
      bill('trk', 'keyword', 'g1'),
      bill('pull', null, 'g1'),
      bill('orph1', null, 'g2'),
      bill('orph2', null, 'g2'),
      // Engaged: one of each kind of engagement, none promoted or cleared.
      bill('e_vote', null), bill('e_pos', null), bill('e_com', null), bill('e_note', null),
      // Engagement that does not count: a deleted comment and an empty note.
      bill('n_com', null), bill('n_note', null),
      // Prioritized: kept like an engaged bill.
      bill('prio', null, null, 'high'),
      // Holds only a permanent skip: counts as analyzed, so it is cleared.
      env.DB.prepare(`INSERT INTO bills (id, bill_number, title, state, status, session, ai_skip_reason) VALUES ('skip', 'SKIP', 't', 'NJ', 'Introduced', 's', 'too_long')`),
      // Holds only a leftover score: cleared too.
      env.DB.prepare(`INSERT INTO bills (id, bill_number, title, state, status, session, relevance_score) VALUES ('score', 'SCORE', 't', 'NJ', 'Introduced', 's', 4)`),
      // Unanalyzed and untracked: nothing to clear.
      env.DB.prepare(`INSERT INTO bills (id, bill_number, title, state, status, session) VALUES ('bare', 'BARE', 't', 'NJ', 'Introduced', 's')`),
    ])
  })

  async function engage() {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO member_votes (id, user_id, bill_id, position) VALUES ('v1', 'u1', 'e_vote', 'support')`),
      env.DB.prepare(`INSERT INTO official_positions (id, bill_id, position, set_by) VALUES ('p1', 'e_pos', 'support', 'u1')`),
      env.DB.prepare(`INSERT INTO comments (id, bill_id, user_id, content) VALUES ('c1', 'e_com', 'u1', 'hi')`),
      env.DB.prepare(`INSERT INTO notes (id, bill_id, user_id, content) VALUES ('n1', 'e_note', 'u1', 'remember')`),
      env.DB.prepare(`INSERT INTO comments (id, bill_id, user_id, content, deleted_at) VALUES ('c2', 'n_com', 'u1', 'gone', '2026-11-02 00:00:00')`),
      env.DB.prepare(`INSERT INTO notes (id, bill_id, user_id, content) VALUES ('n2', 'n_note', 'u1', '')`),
    ])
  }

  it('leaves an engaged bill alone and clears one whose only engagement is deleted or empty', async () => {
    await engage()
    const before = await rows()
    await applyMigrations()
    const after = await rows()
    for (const id of ['e_vote', 'e_pos', 'e_com', 'e_note']) expect(after[id]).toEqual(before[id])
    expect([after.n_com, after.n_note]).toMatchObject([CLEARED, CLEARED])
  })

  it('leaves a prioritized bill alone', async () => {
    const before = (await rows()).prio
    await applyMigrations()
    expect((await rows()).prio).toEqual(before)
  })

  it('clears a bill that holds only a permanent skip', async () => {
    await applyMigrations()
    expect((await rows()).skip).toMatchObject({ ai_skip_reason: null })
  })

  it('clears a bill that holds only a relevance score', async () => {
    await applyMigrations()
    expect((await rows()).score).toMatchObject({ relevance_score: null })
  })

  it('clears the summary, score, tags, claim sources, and AI status of an untracked, ungrouped bill', async () => {
    await applyMigrations()
    expect((await rows()).lone).toMatchObject(CLEARED)
  })

  it('clears a group of untracked bills', async () => {
    await applyMigrations()
    const r = await rows()
    expect([r.orph1, r.orph2]).toMatchObject([CLEARED, CLEARED])
  })

  it('leaves a pulled companion of a tracked bill alone', async () => {
    const before = (await rows()).pull
    await applyMigrations()
    expect((await rows()).pull).toEqual(before)
  })

  it('leaves keyword and manual bills alone', async () => {
    const before = await rows()
    await applyMigrations()
    const after = await rows()
    expect([after.kw, after.man, after.trk]).toEqual([before.kw, before.man, before.trk])
  })

  it('leaves group tags matching the analyses that remain', async () => {
    await applyMigrations()
    const r = await rows()
    expect([r.orph1.group_tags, r.orph2.group_tags, r.lone.group_tags]).toEqual(['[]', '[]', '[]'])
    expect([r.trk.group_tags, r.pull.group_tags]).toEqual(['["Taxes"]', '["Taxes"]'])
  })

  it('changes nothing when its statement runs again', async () => {
    await applyMigrations()
    const once = await rows()
    const sql = (await import('../../migrations/0136_clear_untracked_analyses.sql?raw')).default as string
    for (const stmt of sql.split(';\n').map(s => s.replace(/^(\s*--.*\n)+/gm, '').trim()).filter(Boolean)) await env.DB.prepare(stmt).run()
    expect(await rows()).toEqual(once)
  })
})
