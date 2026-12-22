import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The discussion boundary (#1172). Comments, with their reactions, attachments, notifications, and mutes, and
// member votes are read and written only in src/discussion/, so every read can honor the instance's discussion
// setting in one place. Outside src/discussion/, code may:
//   - import the module only through its index, src/discussion/index.ts;
//   - not import those tables from src/db/schema, or use a namespace import of it except as `schema.<other table>`
//     (no computed access, destructuring, or passing the namespace on), nor `require` anything;
//   - not import the schema at runtime (`await import(...)`), or the module by a namespace (`import * as`);
//   - not reach them through drizzle's relational API (`db.query.<table>`, `db._.fullSchema`), nor take `query`
//     out of an object (`const { query } = db`, `const q = db.query`) where it can't be followed;
//   - not name them in SQL text: the four names only a table has (member_votes, comment_reactions,
//     comment_attachments, bill_mutes) anywhere, and comments and notifications after FROM, JOIN, INTO, UPDATE,
//     TABLE, or a comma in a FROM list, quoted, parenthesized, or schema-qualified; nor pass any of the six to
//     `sql.raw` or `sql.identifier`. In a `sql` template or a prepare()/exec()/raw() argument that check ignores
//     case. In any other string the keyword must be UPPERCASE, so copy like "Removed from comments" passes;
//   - use the module's few reads that ignore the setting (UNCHECKED_EXPORTS, which keep stored discussion from being
//     dropped) only in the files listed for them.
// A new discussion table must be added by hand to DISCUSSION_TABLES, SQL_TABLES, and the SQL patterns below.
// src/db/ defines the tables and is exempt. Checked by scripts/check-discussion-boundary.mjs, which
// `npm run lint` runs.

const SRC = fileURLToPath(new URL('./src', import.meta.url))
const DISCUSSION = path.join(SRC, 'discussion')
const INDEX = path.join(DISCUSSION, 'index')
const DB = path.join(SRC, 'db')
const SCHEMA = path.join(DB, 'schema')
const withoutExt = p => p.replace(/\.(ts|js|mjs)$/, '')

/** The schema exports that are discussion tables. */
export const DISCUSSION_TABLES = new Set(['comments', 'commentReactions', 'commentAttachments', 'memberVotes', 'notifications', 'billMutes'])
/** The discussion tables' SQL names. */
const SQL_TABLES = new Set(['comments', 'comment_reactions', 'comment_attachments', 'member_votes', 'notifications', 'bill_mutes'])
/** Names only a discussion table has, so any mention of one in a string is SQL naming it. */
const SQL_UNAMBIGUOUS = /\b(comment_reactions|comment_attachments|member_votes|bill_mutes)\b/i
/** The two names that are also ordinary words, caught where SQL puts a table: after a keyword or a FROM list's comma. */
const SQL_NAMING = /(?:\b(?:FROM|JOIN|INTO|UPDATE|TABLE)|\bFROM\b[^;()]*?,)\s*(?:\(\s*)*(?:[\w]+\.)?["`[]?(comments|notifications)\b/gi

/**
 * The module's exports that read stored discussion whatever the setting says. They show none of it: they keep a bill
 * that holds comments or votes from being deleted or dropped. Only these files may use them.
 */
export const UNCHECKED_EXPORTS = new Set(['billHasDiscussion', 'billsWithDiscussion', 'discussionCounts', 'engagementCondition'])
const UNCHECKED_USERS = new Set(['lib/draftDelete', 'lib/demoFreeze', 'lib/untrackedAnalysis', 'lib/staleKeywordMatch'].map(f => path.join(SRC, f)))

/** The import path a node names, or null when it is computed at runtime. */
function specifierOf(source) {
  if (source?.type === 'Literal' && typeof source.value === 'string') return source.value
  if (source?.type === 'TemplateLiteral' && source.expressions.length === 0) return source.quasis[0].value.cooked
  return null
}

const inside = (file, dir) => file === dir || file.startsWith(dir + path.sep)

export const discussionBoundary = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const file = withoutExt(context.filename)
    if (!inside(file, SRC) || inside(file, DISCUSSION) || inside(file, DB)) return {}
    const schemaNamespaces = new Set()

    function target(spec) {
      return withoutExt(path.resolve(path.dirname(context.filename), spec))
    }

    function checkImport(node, source) {
      const spec = specifierOf(source)
      if (spec === null) {
        context.report({ node, message: 'An import whose path is computed at runtime can\'t be checked against the discussion boundary.' })
        return
      }
      if (!spec.startsWith('.') && !spec.startsWith('/')) return
      const to = target(spec)
      if (inside(to, DISCUSSION) && to !== INDEX && to !== DISCUSSION) {
        context.report({ node, message: `Code outside src/discussion/ reaches it only through its index, src/discussion/index.ts, not '${spec}'.` })
      }
      if ((to === INDEX || to === DISCUSSION) && node.type === 'ImportDeclaration') {
        for (const s of node.specifiers) {
          if (s.type === 'ImportNamespaceSpecifier') {
            context.report({ node: s, message: 'Import from src/discussion/index.ts by name, not as a namespace, so each use can be checked.' })
          } else if (s.type === 'ImportSpecifier' && UNCHECKED_EXPORTS.has(s.imported.name ?? s.imported.value) && !UNCHECKED_USERS.has(file)) {
            context.report({ node: s, message: `'${s.imported.name}' reads stored discussion whatever the setting says. Use a read that honors it, or add this file to UNCHECKED_USERS if it only keeps stored discussion from being dropped.` })
          }
        }
      }
      if ((to === INDEX || to === DISCUSSION) && node.type === 'ImportExpression') {
        context.report({ node, message: 'Import src/discussion/index.ts statically, by name, so each use can be checked.' })
      }
      if (to === SCHEMA && node.type === 'ImportExpression') {
        context.report({ node, message: 'A runtime import of the schema can\'t be checked against the discussion boundary: import the tables by name.' })
      }
      if (to === SCHEMA && node.type === 'ImportDeclaration') {
        for (const s of node.specifiers) {
          if (s.type === 'ImportNamespaceSpecifier') schemaNamespaces.add(s.local.name)
          else if (s.type === 'ImportSpecifier' && DISCUSSION_TABLES.has(s.imported.name ?? s.imported.value)) {
            context.report({ node: s, message: `'${s.imported.name}' is a discussion table: read or write it through src/discussion/index.ts, which honors the discussion setting.` })
          }
        }
      }
      if (to === SCHEMA && (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration')) {
        context.report({ node, message: 'Re-exporting the schema outside src/db/ would carry the discussion tables past the boundary.' })
      }
    }

    // Whether a string or template element is SQL by where it sits: a `sql` tagged template (`sql`...``, `sql.raw`...``),
    // or the first argument of prepare(), exec(), or raw(). Elsewhere a keyword has to be uppercase to count.
    function inSqlContext(node) {
      const lit = node.type === 'TemplateElement' ? node.parent : node
      if (lit.type !== 'Literal' && lit.type !== 'TemplateLiteral') return false
      const parent = lit.parent
      if (parent?.type === 'TaggedTemplateExpression' && parent.quasi === lit) {
        let tag = parent.tag
        while (tag.type === 'MemberExpression') tag = tag.object
        return tag.type === 'Identifier' && tag.name === 'sql'
      }
      return parent?.type === 'CallExpression' && parent.arguments[0] === lit
        && parent.callee.type === 'MemberExpression' && ['prepare', 'exec', 'raw'].includes(propName(parent.callee))
    }
    function checkText(node, text) {
      const m = SQL_UNAMBIGUOUS.exec(text)
        ?? [...text.matchAll(SQL_NAMING)].find(hit => inSqlContext(node) || /^[A-Z]+\b/.test(hit[0]))
      if (m) context.report({ node, message: `SQL here names the discussion table '${m[1]}': read or write it through src/discussion/index.ts.` })
    }
    const isSchemaNamespace = node => node?.type === 'Identifier' && schemaNamespaces.has(node.name)
    const propName = node => !node.computed && node.property.type === 'Identifier' ? node.property.name : null
    // What reads as a drizzle db: `db`, `tx`, a name ending in Db, or `getDb(...)`. (A table's own `query` column, as
    // saved views have, is read off a row, not a db.)
    const isDb = node => (node.type === 'Identifier' && /^(db|tx)$|Db$/.test(node.name))
      || (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'getDb')

    return {
      ImportDeclaration: node => checkImport(node, node.source),
      ExportNamedDeclaration: node => node.source && checkImport(node, node.source),
      ExportAllDeclaration: node => checkImport(node, node.source),
      ImportExpression: node => checkImport(node, node.source),
      // A schema namespace is used only as `schema.<table>`, so which table it names can be read here.
      Identifier(node) {
        if (!isSchemaNamespace(node)) return
        const parent = node.parent
        if (parent.type === 'ImportNamespaceSpecifier') return
        // A type (`typeof schema`, as AppDb is built) reads no rows.
        if (parent.type === 'TSTypeQuery' || parent.type === 'TSQualifiedName') return
        if (parent.type === 'MemberExpression' && parent.object === node) {
          const name = propName(parent)
          if (name === null) {
            context.report({ node: parent, message: 'Computed access on the schema namespace can\'t be checked against the discussion boundary: name the table.' })
          } else if (DISCUSSION_TABLES.has(name)) {
            context.report({ node: parent, message: `'${name}' is a discussion table: read or write it through src/discussion/index.ts.` })
          }
          return
        }
        context.report({ node, message: 'The schema namespace may be used only as `schema.<table>`: anything else could carry the discussion tables past the boundary.' })
      },
      MemberExpression(node) {
        // drizzle's relational API reaches every table in the schema from any db, with no import.
        const name = propName(node)
        // `query` taken out of a db and used apart from it: `q = db.query`, `f(db.query)`. A call (`c.req.query('x')`)
        // and a table read on it (`db.query.bills`) are fine.
        if (name === 'query' && isDb(node.object) && !(node.parent.type === 'CallExpression' && node.parent.callee === node)
          && !(node.parent.type === 'MemberExpression' && node.parent.object === node)) {
          context.report({ node, message: '`query` used apart from its db can reach a discussion table through drizzle\'s relational API unseen: read `db.query.<table>` in place.' })
        }
        if (node.object.type === 'Identifier' && node.object.name === 'query' && DISCUSSION_TABLES.has(name)) {
          context.report({ node, message: `\`query.${name}\` reaches a discussion table through drizzle's relational API: use src/discussion/index.ts.` })
        }
        if (node.object.type === 'MemberExpression' && propName(node.object) === 'query' && (name === null || DISCUSSION_TABLES.has(name))) {
          context.report({ node, message: `\`query.${name ?? '[…]'}\` reaches a discussion table through drizzle's relational API: use src/discussion/index.ts.` })
        }
        if (node.object.type === 'MemberExpression' && propName(node.object) === '_' && name === 'fullSchema') {
          context.report({ node, message: '`_.fullSchema` reaches every table, the discussion tables included.' })
        }
      },
      // `const { query } = db` takes the relational API out where the rule can't follow it.
      Property(node) {
        if (node.parent.type !== 'ObjectPattern') return
        const init = node.parent.parent?.type === 'VariableDeclarator' ? node.parent.parent.init
          : node.parent.parent?.type === 'AssignmentExpression' ? node.parent.parent.right : null
        if (!init || !isDb(init)) return
        const key = node.key.type === 'Identifier' ? node.key.name : node.key.type === 'Literal' ? node.key.value : null
        if (key === 'query' || key === '_') {
          context.report({ node, message: `Destructuring \`${key}\` can carry drizzle's relational API past the discussion boundary: read \`db.${key}...\` in place.` })
        }
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
          context.report({ node, message: '`require` isn\'t checked against the discussion boundary: use an import.' })
        }
        const callee = node.callee
        if (callee.type === 'MemberExpression' && (propName(callee) === 'raw' || propName(callee) === 'identifier')) {
          const arg = node.arguments[0]
          const text = arg?.type === 'Literal' && typeof arg.value === 'string' ? arg.value
            : arg?.type === 'TemplateLiteral' && arg.expressions.length === 0 ? arg.quasis[0].value.cooked : null
          if (text !== null && SQL_TABLES.has(text.trim().replace(/^["`[]|["`\]]$/g, '').toLowerCase())) {
            context.report({ node, message: `\`${propName(callee)}('${text}')\` names a discussion table: read or write it through src/discussion/index.ts.` })
          }
        }
      },
      Literal(node) { if (typeof node.value === 'string') checkText(node, node.value) },
      TemplateElement(node) { checkText(node, node.value.cooked ?? node.value.raw) },
    }
  },
}
