// Stub, replaced by the renderer.
export interface RenderReport { elements: Record<string, number>; unknown: string[] }
export class BillXmlError extends Error {}
export const MAX_XML_BYTES = 8 * 1024 * 1024
export function renderBillXml(_xml: string, _report?: RenderReport): string { return '' }
export function checkTextPreserved(_xml: string, _html: string): string | null { return undefined as unknown as null }
