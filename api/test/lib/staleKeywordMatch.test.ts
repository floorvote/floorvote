import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, seedBill, seedUser, seedComment } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills, memberVotes, notes, comments } from '../../src/db/schema'
import { engagedKeywordBillIds, settleStaleKeywordBill } from '../../src/lib/staleKeywordMatch'

const db = () => getDb(env.DB)
const stored = async (id: string) => (await db().select({ matchType: bills.matchType }).from(bills).where(eq(bills.id, id)).get())?.matchType

describe('settleStaleKeywordBill', () => {
  beforeEach(clearDb)

  it('protects a keyword bill with engagement as manual and returns that', async () => {
    const id = await seedBill({ matchType: 'keyword', externalId: 'bill:1' })
    const userId = await seedUser({ email: 'a@example.com' })
    await db().insert(memberVotes).values({ id: crypto.randomUUID(), billId: id, userId, position: 'support' })

    expect(await settleStaleKeywordBill(db(), id)).toEqual([{ id, matchType: 'manual' }])
    expect(await stored(id)).toBe('manual')
  })

  it('protects a keyword bill with a priority and nothing else', async () => {
    const id = await seedBill({ matchType: 'keyword', externalId: 'bill:2', priority: 'low' })

    expect(await settleStaleKeywordBill(db(), id)).toEqual([{ id, matchType: 'manual' }])
  })

  it('nulls a keyword bill with no engagement and no priority', async () => {
    const id = await seedBill({ matchType: 'keyword', externalId: 'bill:3' })

    expect(await settleStaleKeywordBill(db(), id)).toEqual([{ id, matchType: null }])
    expect(await stored(id)).toBeNull()
  })

  it('does not count a deleted comment or an empty note', async () => {
    const id = await seedBill({ matchType: 'keyword', externalId: 'bill:4' })
    const userId = await seedUser({ email: 'b@example.com' })
    const commentId = await seedComment(id, userId)
    await db().update(comments).set({ deletedAt: '2026-05-23 00:00:00' }).where(eq(comments.id, commentId))
    await db().insert(notes).values({ id: crypto.randomUUID(), billId: id, userId, content: '' })

    expect(await settleStaleKeywordBill(db(), id)).toEqual([{ id, matchType: null }])
  })

  it('leaves a manual bill alone and returns no row', async () => {
    const id = await seedBill({ matchType: 'manual', externalId: 'bill:5' })

    expect(await settleStaleKeywordBill(db(), id)).toEqual([])
    expect(await stored(id)).toBe('manual')
  })

  it('leaves an unmatched bill alone and returns no row', async () => {
    const id = await seedBill({ matchType: null, externalId: 'bill:6' })

    expect(await settleStaleKeywordBill(db(), id)).toEqual([])
    expect(await stored(id)).toBeNull()
  })

  it('touches only the bill it was given', async () => {
    const id = await seedBill({ matchType: 'keyword', externalId: 'bill:7' })
    const other = await seedBill({ matchType: 'keyword', externalId: 'bill:8' })

    await settleStaleKeywordBill(db(), id)

    expect(await stored(other)).toBe('keyword')
  })
})

describe('engagedKeywordBillIds', () => {
  beforeEach(clearDb)

  it('lists the keyword bills with engagement, for all or for one', async () => {
    const withNote = await seedBill({ matchType: 'keyword', externalId: 'bill:11' })
    const bare = await seedBill({ matchType: 'keyword', externalId: 'bill:12' })
    const manual = await seedBill({ matchType: 'manual', externalId: 'bill:13' })
    const userId = await seedUser({ email: 'c@example.com' })
    await db().insert(notes).values({ id: crypto.randomUUID(), billId: withNote, userId, content: 'x' })
    await db().insert(notes).values({ id: crypto.randomUUID(), billId: manual, userId, content: 'x' })

    expect([...(await engagedKeywordBillIds(db()))]).toEqual([withNote])
    expect((await engagedKeywordBillIds(db(), bare)).size).toBe(0)
    expect([...(await engagedKeywordBillIds(db(), withNote))]).toEqual([withNote])
  })
})
