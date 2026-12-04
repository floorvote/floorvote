import { describe, it, expect, beforeEach, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { bills } from '../../src/db/schema'
import { buildBillDetail } from '../../src/routes/billsApi/detail'

vi.mock('../../src/lib/groupSupplements', () => ({
  loadCompanionSupplements: () => Promise.reject(new Error('supplements load failed')),
}))

async function seed(id: string, billNumber: string, n: number) {
  await getDb(env.DB).insert(bills).values({
    id, externalId: `bill:${n}`, billNumber, title: 'Invented title', state: 'XX', status: '', session: '', groupKey: 'a',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }).run()
}

describe('buildBillDetail — when the companions’ read fails', () => {
  beforeEach(async () => { await clearDb(); stubFetch(() => new Response('{}', { status: 404 })) })

  it('still marks a grouped page, with empty companion rows, so its badges stay', async () => {
    await seed('a', 'AB 1', 101)
    await seed('b', 'SB 2', 102)
    const d = await buildBillDetail(getDb(env.DB), 'a', { id: 'u1', role: 'admin' }, env)
    expect(d.groupSupplements).toEqual({ pageBill: { billId: 'a', billNumber: 'AB 1' }, amendments: [], calendar: [], supplements: [], votes: [] })
  })
})
