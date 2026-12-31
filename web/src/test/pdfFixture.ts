// A tiny PDF made in memory for tests (#1348): one page per entry, each a list
// of lines drawn in Helvetica. A page with no lines has no text layer, as a
// scan's pages don't. Invented text only, never a real bill.

/** The escaped body of a PDF literal string. */
const literal = (line: string) => line.replace(/[()\\]/g, '\\$&')

export function makePdf(pages: readonly (readonly string[])[]): Uint8Array {
  const count = pages.length
  const fontId = 3 + count * 2
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${count} >>`,
  ]
  pages.forEach((lines, i) => {
    const stream = lines.length === 0 ? '' : `BT /F1 12 Tf 14 TL 50 700 Td ${lines.map(l => `(${literal(l)}) Tj T*`).join(' ')} ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`)
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)
  })
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return new TextEncoder().encode(out)
}

/** A `Response` carrying PDF bytes, as the text route serves them. */
export function pdfResponse(pages: readonly (readonly string[])[]): Response {
  return new Response(makePdf(pages) as BodyInit, { status: 200, headers: { 'Content-Type': 'application/pdf' } })
}
