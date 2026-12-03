// Regenerate the provider table on the published "Using data directly from
// legislatures" page from the provider registry. The rest of the page is
// written by hand.
//
//   npm run gen:state-coverage            rewrite the table in docs/content/self-hosting/legislature-data.md
//   npm run gen:state-coverage -- --check exit 1 if the table is stale
//
// Run it after changing a provider's `coverage` or `states`. The drift test (scripts/lib/state-coverage.test.ts)
// fails CI when the committed table is out of date.

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROVIDERS } from '../central/src/providers'
import { PAGE_PATH, withProviderTable } from './lib/state-coverage'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const page = resolve(ROOT, PAGE_PATH)
const committed = readFileSync(page, 'utf8')
const generated = withProviderTable(committed, PROVIDERS)

if (process.argv.includes('--check')) {
  if (committed !== generated) {
    console.error(`The provider table in ${PAGE_PATH} is out of date. Run: npm run gen:state-coverage`)
    process.exit(1)
  }
  console.log('Provider table is up to date.')
} else {
  writeFileSync(page, generated)
  console.log(`Wrote the provider table in ${PAGE_PATH}`)
}
