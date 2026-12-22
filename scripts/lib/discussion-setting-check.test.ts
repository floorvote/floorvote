import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { discussionOn } from '../../api/src/discussion/setting'

// The deploy preflight (api/discussion-setting.mjs, run by api/deploy.sh): a DISCUSSION_FEATURES value the
// runtime would read as "on" by accident must stop the deploy, not leave discussion showing.
const script = new URL('../../api/discussion-setting.mjs', import.meta.url).pathname

/** Runs the check for env `a` against a wrangler.toml whose `a` vars hold `line` (and env `b` holds `other`). */
function check(line: string | null, other: string | null = null) {
  const dir = mkdtempSync(join(tmpdir(), 'discussion-setting-'))
  try {
    writeFileSync(join(dir, 'wrangler.toml'), [
      'name = "floorvote-test"',
      '[env.a]',
      '[env.a.vars]',
      'APP_NAME = "A"',
      ...(line === null ? [] : [line]),
      '[env.b]',
      '[env.b.vars]',
      'APP_NAME = "B"',
      ...(other === null ? [] : [other]),
      '',
    ].join('\n'))
    try {
      const out = execFileSync(process.execPath, [script, 'check', 'a'], {
        cwd: dir, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, WRANGLER_LOG_PATH: dir },
      })
      return { ok: true, out, err: '' }
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string }
      return { ok: false, out: err.stdout ?? '', err: err.stderr ?? '' }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('discussion setting deploy check', () => {
  it('is silent and passes when the setting is unset', () => {
    const r = check(null)
    expect(r).toMatchObject({ ok: true, out: '' })
  })

  it.each([
    ['DISCUSSION_FEATURES = "off"'],
    ['DISCUSSION_FEATURES = "OFF"'],
    ['DISCUSSION_FEATURES = false'],
    ['DISCUSSION_FEATURES = 0'],
    ['DISCUSSION_FEATURES = "no"'],
    ['DISCUSSION_FEATURES = "  Off  "'],
    ['DISCUSSION_FEATURES   =   "false"'],
  ])('passes and says discussion is off for %s', line => {
    const r = check(line)
    expect(r.ok).toBe(true)
    expect(r.out).toMatch(/team discussion is off for env a/i)
  })

  it.each([
    ['DISCUSSION_FEATURES = "on"'],
    ['DISCUSSION_FEATURES = "true"'],
    ['DISCUSSION_FEATURES = true'],
    ['DISCUSSION_FEATURES = 1'],
    ['DISCUSSION_FEATURES = "yes"'],
    ['DISCUSSION_FEATURES = "ON"'],
  ])('passes silently for the on value %s', line => {
    expect(check(line)).toMatchObject({ ok: true, out: '' })
  })

  it('treats an empty string as unset: passes silently, and the runtime reads it as on', () => {
    expect(check('DISCUSSION_FEATURES = ""')).toMatchObject({ ok: true, out: '' })
    expect(discussionOn({ DISCUSSION_FEATURES: '' })).toBe(true)
  })

  it.each([
    ['DISCUSSION_FEATURES = "disabled"', 'disabled'],
    ['DISCUSSION_FEATURES = "of"', 'of'],
    ['DISCUSSION_FEATURES = "offf"', 'offf'],
    ['DISCUSSION_FEATURES = 2', '2'],
  ])('stops the deploy for %s, naming the env, the value, and the fix', (line, value) => {
    const r = check(line)
    expect(r.ok).toBe(false)
    expect(r.err).toContain('DISCUSSION_FEATURES')
    expect(r.err).toContain(`"${value}"`)
    expect(r.err).toContain('env a')
    expect(r.err).toContain('DISCUSSION_FEATURES = "off"')
    expect(r.err).toMatch(/remove the line/i)
  })

  it("ignores a value in a different env's vars block", () => {
    expect(check(null, 'DISCUSSION_FEATURES = "disabled"')).toMatchObject({ ok: true, out: '' })
    expect(check(null, 'DISCUSSION_FEATURES = "off"')).toMatchObject({ ok: true, out: '' })
  })

  // Each value goes through the script itself, so its lists can't drift from setting.ts: a value the deploy calls
  // off must be off at runtime, and one it lets through in silence must be on.
  it.each(['off', 'OFF', 'false', '0', 'no', 'on', 'true', '1', 'yes'])('agrees with the runtime on "%s"', v => {
    const r = check(`DISCUSSION_FEATURES = "${v}"`)
    expect(r.ok).toBe(true)
    const saysOff = /team discussion is off/i.test(r.out)
    expect(discussionOn({ DISCUSSION_FEATURES: v })).toBe(!saysOff)
  })

  it.each(['disabled', 'of', 'none', 'nope', 'n', 'f', 'disable', 'null'])('stops on "%s", which the runtime would read as on', v => {
    expect(discussionOn({ DISCUSSION_FEATURES: v })).toBe(true)
    expect(check(`DISCUSSION_FEATURES = "${v}"`).ok).toBe(false)
  })
})
