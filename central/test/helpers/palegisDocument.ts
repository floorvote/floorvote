import { strToU8, zipSync } from 'fflate'

/** A printed version's word processor file, with the marks and settings the General Assembly's files have. */
export function paDocument(body: string): Uint8Array {
  const ns = ['office', 'style', 'text', 'table', 'draw'].map(n => `xmlns:${n}="urn:oasis:names:tc:opendocument:xmlns:${n}:1.0"`).join(' ')
  const style = (family: string, name: string, attributes: string, parent = '') =>
    `<style:style style:name="${name}" style:family="${family}"${parent && ` style:parent-style-name="${parent}"`}><style:text-properties ${attributes}/></style:style>`
  return zipSync({
    mimetype: strToU8('application/vnd.oasis.opendocument.text'),
    'styles.xml': strToU8(`<?xml version="1.0"?><office:document-styles ${ns}><office:styles>${style('paragraph', 'Added', 'style:text-underline-style="solid"')}</office:styles></office:document-styles>`),
    'content.xml': strToU8(`<?xml version="1.0"?><office:document-content ${ns}><office:automatic-styles>`
      + style('text', 'T1', 'style:text-line-through-style="solid"') + style('text', 'T2', 'style:text-underline-style="none"')
      + style('text', 'T3', 'text:display="none"') + style('paragraph', 'P1', 'style:font-name="New"', 'Added')
      + `</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  })
}
