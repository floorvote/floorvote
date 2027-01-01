import { describe, it, expect } from 'vitest'

// pdf.js stays out of the main bundle (#1348): the only code that names it is
// pdfText.ts, and only through import(), never a static import. The build check
// (scripts/check-pdfjs-lazy.mjs) proves the same of the built chunks.
const sources = import.meta.glob(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>

describe('pdf.js imports', () => {
  it('are made only by pdfText.ts', () => {
    const naming = Object.entries(sources).filter(([, code]) => /['"]pdfjs-dist(?:\/|['"])/.test(code)).map(([path]) => path)
    expect(naming).toEqual(['./pdfText.ts'])
  })

  it('are all dynamic, never `import … from`, `import \'…\'`, or `export … from`', () => {
    const code = sources['./pdfText.ts']
    expect(code).toMatch(/await import\('pdfjs-dist'\)/)
    expect(code).not.toMatch(/^\s*(import|export)\b[^\n]*['"]pdfjs-dist/m)
  })
})
