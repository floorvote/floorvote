import { Hono } from 'hono'
import { eq, and, inArray } from 'drizzle-orm'
import { requireAdmin } from '../../middleware/auth'
import { getDb } from '../../db/client'
import {
  bills, officialPositions, notes, feedEvents,
  billCustomFieldValues, customFieldDefinitions,
} from '../../db/schema'
import type { AppEnv } from '../../types'
import { demoCreatedAt, demoNowDb } from '../../lib/demoClock'
import { resolveCustomFieldValues } from '../../lib/customFieldValues'
import { inGroupOf, loadGroupNotes, mergeGroupNotes } from '../../lib/companionGroups'
import { loadGroupTeamValues, recordFieldChanges } from '../../lib/teamFields'

// The most companion notes one note save may merge away.
const MAX_NOTE_MERGES = 50

export function registerEngagementRoutes(router: Hono<AppEnv>) {
  // POST /bills/:id/position — admin only
  router.post('/:id/position', requireAdmin, async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const currentUser = c.get('user')
    const bill = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, id)).get()
    if (!bill) return c.json({ error: 'Not found' }, 404)
    const body = await c.req.json<{ position?: string }>().catch(() => ({} as { position?: string }))
    if (!body.position) return c.json({ error: 'position is required' }, 400)
    const VALID_POSITIONS = ['Support', 'Oppose', 'Amend', 'Monitor', 'No Position']
    if (!VALID_POSITIONS.includes(body.position)) {
      return c.json({ error: 'Invalid position' }, 400)
    }

    // Stored on this bill, and the most recent in its companion group, so the
    // whole group reads it.
    const old = (await loadGroupTeamValues(db, id)).position?.position ?? null
    const now = demoNowDb(c.env)
    const existing = await db.select().from(officialPositions).where(eq(officialPositions.billId, id)).get()
    if (existing) {
      await db.update(officialPositions)
        .set({ position: body.position, setBy: currentUser.id, updatedAt: now })
        .where(eq(officialPositions.id, existing.id))
    } else {
      await db.insert(officialPositions).values({
        id: crypto.randomUUID(),
        billId: id,
        position: body.position,
        setBy: currentUser.id,
        createdAt: now,
        updatedAt: now,
      })
    }

    await db.insert(feedEvents).values({
      id: crypto.randomUUID(),
      type: 'position_set',
      billId: id,
      userId: currentUser.id,
      metadata: JSON.stringify({ position: body.position }),
      ...demoCreatedAt(c.env),
    })
    await recordFieldChanges(db, [{ billId: id, field: 'position', label: 'position', old, new: body.position }], currentUser.id, now)

    return c.json({ position: body.position })
  })

  // DELETE /bills/:id/position — admin only
  router.delete('/:id/position', requireAdmin, async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const bill = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, id)).get()
    if (!bill) return c.json({ error: 'Not found' }, 404)
    // Cleared on every bill in the companion group: an older position left on
    // a companion would otherwise become the group's.
    const old = (await loadGroupTeamValues(db, id)).position?.position ?? null
    await db.delete(officialPositions).where(inGroupOf(officialPositions.billId, id))
    await db.update(feedEvents)
      .set({ suppressed: true })
      .where(and(inGroupOf(feedEvents.billId, id), eq(feedEvents.type, 'position_set')))
    await recordFieldChanges(db, [{ billId: id, field: 'position', label: 'position', old, new: null }], c.get('user').id, demoNowDb(c.env))
    return new Response(null, { status: 204 })
  })

  // GET /bills/:id/note
  router.get('/:id/note', async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const currentUser = c.get('user')
    // The member's notes across the companion group: each one, and the one
    // note to edit that holds them all.
    const groupNotes = await loadGroupNotes(db, id, currentUser.id)
    return c.json({ content: mergeGroupNotes(groupNotes), notes: groupNotes })
  })

  // PUT /bills/:id/note
  router.put('/:id/note', async (c) => {
    const db = getDb(c.env.DB)
    const { id } = c.req.param()
    const currentUser = c.get('user')
    const bill = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, id)).get()
    if (!bill) return c.json({ error: 'Not found' }, 404)
    const body = await c.req.json<{ content?: string; merges?: unknown }>().catch(() => ({} as { content?: string; merges?: unknown }))
    const content = body.content ?? ''
    // The companion bills whose notes the page showed with this one, and
    // which this save therefore replaces. A group is a handful of bills, so
    // more than MAX_NOTE_MERGES is not a page's request.
    const merges = [...new Set(Array.isArray(body.merges) ? body.merges.filter((m): m is string => typeof m === 'string' && m !== id) : [])]
    if (merges.length > MAX_NOTE_MERGES) return c.json({ error: `merges may name at most ${MAX_NOTE_MERGES} bills` }, 400)
    if (new TextEncoder().encode(content).length > 51_200) {
      return c.json({ error: 'Note too long (max 50 KB)' }, 400)
    }
    const now = demoNowDb(c.env)

    const upsert = db.insert(notes)
      .values({
        id: crypto.randomUUID(),
        billId: id,
        userId: currentUser.id,
        content,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [notes.billId, notes.userId],
        set: { content, updatedAt: now },
      })
    // One note per member per companion group: the page showed the member's
    // notes from other bills with this one, and the edit replaces them. Only
    // the ones it showed, so a page loaded before the bills were grouped never
    // deletes a note its member didn't see. Only notes in this bill's group,
    // and only this member's. One batch, so two pages saving at once leave
    // the later save's note rather than neither.
    if (merges.length === 0) {
      await upsert
    } else {
      await db.batch([upsert, db.delete(notes).where(and(
        eq(notes.userId, currentUser.id),
        inGroupOf(notes.billId, id),
        inArray(notes.billId, merges),
      ))])
    }

    return c.json({ content })
  })

  // PUT /bills/:id/custom-fields — set custom field values (admin/owner only)
  router.put('/:id/custom-fields', async (c) => {
    const currentUser = c.get('user')
    if (currentUser.role !== 'admin' && currentUser.role !== 'owner') {
      return c.json({ error: 'Forbidden' }, 403)
    }

    const billId = c.req.param('id')
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>))
    const db = getDb(c.env.DB)

    const bill = await db.select({ id: bills.id }).from(bills).where(eq(bills.id, billId)).get()
    if (!bill) return c.json({ error: 'Bill not found' }, 404)

    const resolved = await resolveCustomFieldValues(db, body)
    if (!resolved.ok) return c.json(resolved.error, 400)

    // A value is stored on this bill and is the most recent in its companion
    // group, so the group reads it. Clearing clears it on every member.
    const before = (await loadGroupTeamValues(db, billId)).customFields
    const fieldIds = resolved.values.map(v => v.fieldId)
    const labelOf = new Map(fieldIds.length === 0 ? [] : (await db.select({ id: customFieldDefinitions.id, name: customFieldDefinitions.name })
      .from(customFieldDefinitions).where(inArray(customFieldDefinitions.id, fieldIds)).all()).map(d => [d.id, d.name]))
    const now = demoNowDb(c.env)
    for (const { fieldId, value: storeValue } of resolved.values) {
      if (storeValue === null) {
        await db.delete(billCustomFieldValues)
          .where(and(
            inGroupOf(billCustomFieldValues.billId, billId),
            eq(billCustomFieldValues.fieldId, fieldId),
          ))
      } else {
        await db.insert(billCustomFieldValues)
          .values({ billId, fieldId, value: storeValue, setBy: currentUser.id, updatedAt: now })
          .onConflictDoUpdate({
            target: [billCustomFieldValues.billId, billCustomFieldValues.fieldId],
            set: { value: storeValue, setBy: currentUser.id, updatedAt: now },
          })
      }
    }
    await recordFieldChanges(db, resolved.values.map(({ fieldId, value }) => ({
      billId, field: 'customField' as const, fieldId, label: labelOf.get(fieldId) ?? fieldId, old: before.get(fieldId)?.value ?? null, new: value,
    })), currentUser.id, now)

    return c.json({ ok: true })
  })
}
