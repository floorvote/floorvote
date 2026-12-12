import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The discussion boundary (#1172). Comments, with their reactions, attachments, notifications, and mutes, and
// member votes are read and written only in src/discussion/, so every read can honor the instance's discussion
// setting in one place. Outside src/discussion/, code may:
//   - import the module only through its index, src/discussion/index.ts;
//   - not import those tables from src/db/schema, or reach them as `schema.<table>` on a namespace import;
//   - not name them in SQL text (FROM, JOIN, INTO, UPDATE, TABLE).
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
/** SQL text that names a discussion table. */
const SQL_NAMING = /\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+(comments|comment_reactions|comment_attachments|member_votes|notifications|bill_mutes)\b/i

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

    function checkText(node, text) {
      const m = SQL_NAMING.exec(text)
      if (m) context.report({ node, message: `SQL here names the discussion table '${m[1]}': read or write it through src/discussion/index.ts.` })
    }

    return {
      ImportDeclaration: node => checkImport(node, node.source),
      ExportNamedDeclaration: node => node.source && checkImport(node, node.source),
      ExportAllDeclaration: node => checkImport(node, node.source),
      ImportExpression: node => checkImport(node, node.source),
      MemberExpression(node) {
        if (node.object.type === 'Identifier' && schemaNamespaces.has(node.object.name)
          && node.property.type === 'Identifier' && !node.computed && DISCUSSION_TABLES.has(node.property.name)) {
          context.report({ node, message: `'${node.property.name}' is a discussion table: read or write it through src/discussion/index.ts.` })
        }
      },
      Literal(node) { if (typeof node.value === 'string') checkText(node, node.value) },
      TemplateElement(node) { checkText(node, node.value.cooked ?? node.value.raw) },
    }
  },
}
