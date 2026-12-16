import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Runs new-instance.sh's own read_secret_source, cut out of the script, so the
// bash reader is held to what the TypeScript reader in verify-instance.ts does:
// first line only, a trailing carriage return and surrounding whitespace dropped.

const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'new-instance.sh')

function readSecret(src: string, stdin = ''): string {
  const fn = fs.readFileSync(script, 'utf8').match(/^read_secret_source\(\) \{[\s\S]*?^\}$/m)?.[0]
  if (!fn) throw new Error('read_secret_source not found in new-instance.sh')
  return execFileSync('bash', ['-c', `die() { echo "$*" >&2; exit 1; }\n${fn}\nread_secret_source "$1"`, 'test', src], { input: stdin }).toString()
}

describe('new-instance.sh read_secret_source', () => {
  it('drops a trailing carriage return and surrounding whitespace from a file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-secret-'))
    try {
      const file = path.join(dir, 'secret')
      fs.writeFileSync(file, '  s3cret-value \t\r\nsecond line\r\n', { mode: 0o600 })
      expect(readSecret(file)).toBe('s3cret-value')
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })

  it('drops them from stdin too', () => {
    expect(readSecret('-', 's3cret-value\r\n')).toBe('s3cret-value')
  })

  it('keeps a secret that has no extra characters unchanged', () => {
    expect(readSecret('-', 's3cret-value')).toBe('s3cret-value')
  })
})
