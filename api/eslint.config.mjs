import tsPlugin from '@typescript-eslint/eslint-plugin'
import tsParser from '@typescript-eslint/parser'
import { discussionBoundary } from './eslint-discussion-boundary.mjs'

// Type-aware lint for the tenant Worker. Focused on the Workers-specific
// hazards that tsc does not catch — chiefly floating promises (dropped errors
// in queue consumers / waitUntil paths). Tooling (eslint, @typescript-eslint)
// is shared via the root install (same as web/).
export default [
  { ignores: ['dist/**', 'migrations/**', '.wrangler/**'] },
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: { project: './tsconfig.json' },
    },
    plugins: { '@typescript-eslint': tsPlugin },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  // The discussion boundary: comments and member votes are reached only through src/discussion/index.ts (#1172).
  {
    files: ['src/**/*.ts'],
    plugins: { local: { rules: { 'discussion-boundary': discussionBoundary } } },
    rules: { 'local/discussion-boundary': 'error' },
  },
]
