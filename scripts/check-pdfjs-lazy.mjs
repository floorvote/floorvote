// Fails when pdf.js is part of the web app's main bundle (#1348). pdf.js reads a
// PDF's text so a pasted passage can become a bill quote; it is loaded by a
// dynamic import() when a paste needs it, so a reader who never pastes from a PDF
// never downloads it. Run after `npm run build` in web/: the entry chunk and every
// chunk it imports statically must not hold pdf.js's own code, and the build must
// have a chunk that does (so a marker that stopped matching can't pass this).
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../web/dist')
// A string inside pdf.js's own source, not in FloorVote's code that calls it.
const MARKER = 'Setting up fake worker'

const html = readFileSync(join(dist, 'index.html'), 'utf8')
const entries = [...html.matchAll(/<(?:script|link)\b[^>]*(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map(m => m[1])
if (entries.length === 0) { console.error('check-pdfjs-lazy: no entry script found in web/dist/index.html'); process.exit(2) }

/** Every chunk the entries import statically (`import x from "./a.js"`, `import "./a.js"`, `export … from "./a.js"`), not dynamic import(). */
const seen = new Set()
const queue = [...entries]
while (queue.length > 0) {
  const file = queue.pop()
  if (seen.has(file)) continue
  seen.add(file)
  const code = readFileSync(join(dist, file), 'utf8')
  for (const m of code.matchAll(/(?:^|[;}\s])(?:import|export)\b[^;()]*?from\s*["']\.\/([^"']+\.js)["']|(?:^|[;}\s])import\s*["']\.\/([^"']+\.js)["']/g)) {
    queue.push(`assets/${m[1] ?? m[2]}`)
  }
}

const inMain = [...seen].filter(f => readFileSync(join(dist, f), 'utf8').includes(MARKER))
const anywhere = readdirSync(join(dist, 'assets')).filter(f => f.endsWith('.js') && readFileSync(join(dist, 'assets', f), 'utf8').includes(MARKER))
if (anywhere.length === 0) { console.error(`check-pdfjs-lazy: no chunk holds pdf.js ("${MARKER}"), so this check can't tell. Update its marker.`); process.exit(2) }
if (inMain.length > 0) { console.error(`check-pdfjs-lazy: pdf.js is in the main bundle: ${inMain.join(', ')}`); process.exit(1) }
console.log(`check-pdfjs-lazy: ok. ${seen.size} chunk(s) load at startup and none holds pdf.js; it is in ${anywhere.join(', ')}.`)
