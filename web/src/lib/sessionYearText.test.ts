import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

// The Session year control became the Session menu (#1332), so neither the app nor the operator docs may call it Session year.

const ROOT = resolve(__dirname, '../../..')

function files(dir: string, keep: (f: string) => boolean): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (name === 'node_modules' || name === 'dist') return []
    return statSync(path).isDirectory() ? files(path, keep) : keep(path) ? [path] : []
  })
}

const offenders = (paths: string[]) => paths.filter(p => /session year/i.test(readFileSync(p, 'utf8')))

describe('"Session year" text', () => {
  it('is gone from the app', () => {
    const app = files(join(ROOT, 'web/src'), f => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f))
    expect(offenders(app).map(p => p.slice(ROOT.length))).toEqual([])
  })

  it('is gone from the operator docs', () => {
    const docs = files(join(ROOT, 'docs/content'), f => f.endsWith('.md'))
    expect(offenders(docs).map(p => p.slice(ROOT.length))).toEqual([])
  })

  it('is gone from the release notes in progress', () => {
    expect(offenders([join(ROOT, 'docs/internal/release-notes-next.md')]).map(p => p.slice(ROOT.length))).toEqual([])
  })
})
