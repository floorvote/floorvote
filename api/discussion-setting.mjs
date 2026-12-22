import { unstable_readConfig as readConfig } from 'wrangler'

// Deploy preflight: DISCUSSION_FEATURES (src/discussion/setting.ts) turns team discussion off, and the runtime reads
// any value it doesn't recognize as ON. An operator who sets it for privacy and mistypes it ("disabled", "of") would
// fail open without a sign, so the deploy stops on one. An empty string counts as unset, which is how the runtime
// reads it too. Keep these lists the same as setting.ts's (scripts/lib/discussion-setting-check.test.ts checks them).
const OFF = ['off', 'false', '0', 'no']
const ON = ['on', 'true', '1', 'yes']

const [action, env] = process.argv.slice(2)
if (action !== 'check' || !env) throw new Error('Usage from api/: node discussion-setting.mjs check ENV')
const { vars } = readConfig({ config: 'wrangler.toml', env })
// String(): an unquoted `false` or `0` in wrangler.toml arrives as a boolean or number, not text.
const raw = vars.DISCUSSION_FEATURES
const value = raw === undefined || raw === null ? '' : String(raw)
const normal = value.trim().toLowerCase()
if (normal === '') process.exit(0)
if (OFF.includes(normal)) {
  console.log(`Team discussion is off for env ${env} (DISCUSSION_FEATURES = ${JSON.stringify(value)}).`)
} else if (!ON.includes(normal)) {
  throw new Error(`DISCUSSION_FEATURES is "${value}" in env ${env}, which is not a value FloorVote recognizes, so discussion would stay on.
Set DISCUSSION_FEATURES = "off" under [env.${env}.vars] in wrangler.toml to turn team discussion off, or remove the line to leave it on.`)
}
