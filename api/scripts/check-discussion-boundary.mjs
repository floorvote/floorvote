// Fixture check for the discussion boundary rule (eslint-discussion-boundary.mjs). Runs in plain Node, since the
// api's vitest runs in the Workers pool; `npm run lint` runs it after ESLint. Each case lints a snippet as if it
// lived at the given path and says how many boundary errors it should raise. Nothing is written to disk.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Linter } from 'eslint'
import tsParser from '@typescript-eslint/parser'
import { discussionBoundary } from '../eslint-discussion-boundary.mjs'

const api = fileURLToPath(new URL('..', import.meta.url))
const linter = new Linter({ cwd: api })
const config = [{
  files: ['**/*.ts'],
  languageOptions: { parser: tsParser },
  plugins: { local: { rules: { 'discussion-boundary': discussionBoundary } } },
  rules: { 'local/discussion-boundary': 'error' },
}]

const LIB = 'src/lib/x.ts'
const ROUTE = 'src/routes/billsApi/x.ts'
const INSIDE = 'src/discussion/x.ts'

// [file, code, expected boundary errors]
const cases = [
  // Outside: the index passes, however it's spelled.
  [LIB, "import { loadBillPageDiscussion } from '../discussion'", 0],
  [LIB, "import { loadBillPageDiscussion } from '../discussion/index'", 0],
  [ROUTE, "import { listVoteRows } from '../../discussion'", 0],
  // ...anything deeper in it fails.
  [LIB, "import { groupVotes } from '../discussion/votes'", 1],
  [ROUTE, "import { commentsApiRouter } from '../../discussion/routes/comments'", 1],
  [LIB, "export { groupVotes } from '../discussion/votes'", 1],
  [LIB, "export const m = () => import('../discussion/votes')", 1],
  [LIB, "export const m = (p: string) => import(p)", 1],
  // Other schema tables pass. A discussion table fails, by name or through a namespace.
  [LIB, "import { bills, notes } from '../db/schema'", 0],
  [LIB, "import { bills, comments } from '../db/schema'", 1],
  [LIB, "import { memberVotes as v, billMutes } from '../db/schema'", 2],
  [LIB, "import * as schema from '../db/schema'\nexport const t = schema.bills", 0],
  [LIB, "import * as schema from '../db/schema'\nexport const t = schema.commentReactions", 1],
  [LIB, "export * from '../db/schema'", 1],
  // SQL text naming a discussion table fails, in a string or a template.
  [LIB, "export const q = 'SELECT id FROM bills'", 0],
  [LIB, "export const q = 'DELETE FROM member_votes'", 1],
  [LIB, "export const q = (x: string) => `SELECT 1 FROM bills b JOIN comments c ON c.bill_id = b.id WHERE b.id = ${x}`", 1],
  [LIB, "export const q = `INSERT OR IGNORE INTO notifications (id) VALUES (?)`", 1],
  [LIB, "export const kind = 'comments'", 0],
  // Ordinary English that happens to hold a keyword and one of the two ambiguous names is not SQL: only an
  // uppercase keyword makes a plain string SQL. In a sql template or a prepare()/exec() argument, case doesn't matter.
  [LIB, "export const t = 'Update notifications when you are mentioned'", 0],
  [LIB, "export const t = 'Removed from comments'", 0],
  [LIB, "export const t = 'Join comments on this bill'", 0],
  [LIB, "export const t = 'Turn replies into notifications'", 0],
  [LIB, "export const t = (n: number) => `You were removed from the bill, comments stay (${n})`", 0],
  [LIB, "export const t = 'table comments'", 0],
  [LIB, "import { sql } from 'drizzle-orm'\nexport const q = sql`select 1 from comments`", 1],
  [LIB, "import { sql } from 'drizzle-orm'\nexport const q = sql`select 1 from bills b join notifications n on n.bill_id = b.id`", 1],
  [LIB, "import { sql } from 'drizzle-orm'\nexport const q = sql`select 1 from bills`", 0],
  [LIB, "export const f = (db: any) => db.prepare('select * from notifications')", 1],
  [LIB, "export const f = (db: any) => db.prepare(`select * from comments where id = ?`)", 1],
  [LIB, "export const f = (db: any) => db.exec('delete from comments')", 1],
  [LIB, "export const f = (db: any) => db.prepare('select * from bills')", 0],
  [LIB, "export const q = 'SELECT id FROM comments WHERE x'", 1],
  [LIB, "export const q = 'select id from Comments where x'", 0],
  [LIB, "export const q = 'SELECT id FROM bills b, comments c'", 1],
  [LIB, "export const q = 'removed from comments. SELECT id FROM comments'", 1],
  [LIB, "export const q = 'select id from member_votes'", 1],
  [LIB, "export const q = 'We keep comment_reactions private'", 1],
  [LIB, 'export const q = \'SELECT 1 FROM "comments"\'', 1],
  [LIB, "export const q = 'SELECT 1 FROM main.comments'", 1],
  [LIB, "export const q = 'SELECT 1 FROM bills b, comments c WHERE c.bill_id = b.id'", 1],
  [LIB, "export const q = 'SELECT 1 FROM bills b, notes n WHERE n.bill_id = b.id'", 0],
  [LIB, "export const t = 'member_votes'", 1],
  [LIB, "export const q = 'SELECT 1 FROM ' + 'comment_reactions'", 1],
  [LIB, "import { sql } from 'drizzle-orm'\nexport const t = sql.raw('comments')", 1],
  [LIB, "import { sql } from 'drizzle-orm'\nexport const t = sql.raw('bills')", 0],
  // Every other way to the tables: the relational API, the namespace used other than as schema.<table>, require.
  [LIB, "export const f = (db: any) => db.query.comments.findMany()", 1],
  [LIB, "export const f = (db: any) => db.query['memberVotes']", 1],
  [LIB, "export const f = (db: any) => db.query.bills.findMany()", 0],
  [LIB, "export const f = (db: any) => db._.fullSchema", 1],
  [LIB, "import * as schema from '../db/schema'\nexport const t = schema['comments']", 1],
  [LIB, "import * as schema from '../db/schema'\nconst { memberVotes } = schema\nexport { memberVotes }", 1],
  [LIB, "import * as schema from '../db/schema'\nexport const all = Object.values(schema)", 1],
  [LIB, "import type * as schema from '../db/schema'\nexport type S = typeof schema", 0],
  [LIB, "export const s = require('../db/schema').comments", 1],
  // Ways around the rule a review found (#1172): a runtime schema import, the relational API taken out of a db,
  // sql.identifier, and a parenthesized table.
  [LIB, "export const f = async () => (await import('../db/schema')).comments", 1],
  [LIB, "export const f = async (db: any) => { const { query } = db; return query.memberVotes.findMany() }", 2],
  [LIB, "export const f = (db: any) => { const q = db.query; return q }", 1],
  [LIB, "export const f = (getDb: any, d: any) => getDb(d).query", 1],
  [LIB, "import { sql } from 'drizzle-orm'\nexport const t = sql.identifier('comments')", 1],
  [LIB, "export const q = 'SELECT * FROM (comments)'", 1],
  [LIB, "export const q = 'SELECT * FROM ( notifications ) n'", 1],
  // ...while a saved view's `query` column, a request's query(), and db.query on other tables pass.
  [LIB, "export const f = (view: any) => view.query", 0],
  [LIB, "export const f = (c: any) => c.req.query('page')", 0],
  [LIB, "export const f = (row: any) => { const { query } = row; return query }", 0],
  [LIB, "export const f = (db: any) => db.query.bills.findMany()", 0],
  [LIB, "import { sql } from 'drizzle-orm'\nexport const t = sql.identifier('bills')", 0],
  // The module: by name, statically, and its reads that ignore the setting only where they keep stored discussion.
  [LIB, "import * as discussion from '../discussion'", 1],
  [LIB, "export const m = () => import('../discussion')", 1],
  [LIB, "import { billHasDiscussion } from '../discussion'", 1],
  [ROUTE, "import { billsWithDiscussion, discussionCounts } from '../../discussion'", 2],
  ['src/lib/draftDelete.ts', "import { billHasDiscussion, billsWithDiscussion, discussionCounts } from '../discussion'", 0],
  ['src/lib/untrackedAnalysis.ts', "import { billHasDiscussion } from '../discussion'", 0],
  // engagementCondition counts stored discussion whatever the setting says, so it has the same two users.
  [LIB, "import { engagementCondition } from '../discussion'", 1],
  [ROUTE, "import { engagementCondition } from '../../discussion'", 1],
  ['src/lib/untrackedAnalysis.ts', "import { engagementCondition } from '../discussion'", 0],
  ['src/lib/staleKeywordMatch.ts', "import { engagementCondition } from '../discussion'", 0],
  // Inside the module, and the schema itself, anything goes.
  [INSIDE, "import { comments } from '../db/schema'\nexport const q = 'DELETE FROM comments'", 0],
  ['src/discussion/routes/x.ts', "import { groupVotes } from '../votes'", 0],
  ['src/db/rowid.ts', "import { comments } from './schema'", 0],
]

let failures = 0
for (const [file, code, expected] of cases) {
  const messages = linter.verify(code, config, { filename: path.join(api, file) })
  const fatal = messages.filter(m => m.fatal)
  const errors = messages.filter(m => m.ruleId === 'local/discussion-boundary')
  if (fatal.length > 0 || errors.length !== expected) {
    failures++
    console.error(`✗ ${file}: ${code}\n  expected ${expected} boundary error(s), got ${errors.length}`)
    for (const m of [...fatal, ...errors]) console.error(`    ${m.message}`)
  }
}
if (failures > 0) {
  console.error(`${failures} of ${cases.length} discussion boundary cases failed`)
  process.exit(1)
}
console.log(`discussion boundary: ${cases.length} cases pass`)
