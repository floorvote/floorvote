import DOMPurify from 'dompurify'
import { rejectedQuoteAttrs } from '../../../shared/commentQuoteAttrs'

// Explicit URI allowlist: restrict link schemes to http(s)/mailto/tel. The shape
// (a scheme branch PLUS a non-scheme branch for plain/relative values) intentionally
// mirrors DOMPurify's default, so that non-URI attribute values like target="_blank"
// and rel still pass — a naive /^https?:/ would make DOMPurify reject those and strip
// target/rel.
export const ALLOWED_URI_REGEXP = /^(?:(?:https?|mailto|tel):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

// Force rel="noopener noreferrer" on any anchor that opens a new context
// (target=...), closing reverse-tabnabbing on rendered links.
export function forceLinkRel(node: Element) {
  if (node.tagName === 'A' && node.hasAttribute('target')) {
    node.setAttribute('rel', 'noopener noreferrer')
  }
}

// A quote's attributes (a reply quote's data-comment-id, #1344, and a bill quote's, #1347):
// only on a blockquote, only as plain values. shared/commentQuoteAttrs.ts holds the rules,
// which the server's sanitizer (api/src/lib/sanitizeHtml.ts) uses on write.
export function restrictQuoteAttrs(node: Element) {
  if (!node.getAttribute) return
  for (const name of rejectedQuoteAttrs(node.tagName.toLowerCase(), n => node.getAttribute(n))) node.removeAttribute(name)
}

// DOMPurify keeps any data-* attribute by default, and turning that off also stops it passing a listed one
// whose value looks like a scheme (data-id="user:1"). So keep the default and drop the unlisted ones here,
// leaving the allow-list exact, as on the server.
export function dropUnlistedDataAttrs(node: Element, allowedAttr: string[]) {
  for (const name of node.getAttributeNames?.() ?? []) {
    if (name.startsWith('data-') && !allowedAttr.includes(name)) node.removeAttribute(name)
  }
}

export interface SanitizeOptions {
  allowedTags: string[]
  allowedAttr: string[]
}

/**
 * Sanitize an HTML string with the given allowlists. Scopes the link and
 * reply-quote hook to this call (add → sanitize → remove) so it can't leak into other
 * DOMPurify consumers in the app.
 */
export function sanitizeHtml(html: string, { allowedTags, allowedAttr }: SanitizeOptions): string {
  const afterSanitizeAttributes = (node: Element) => {
    forceLinkRel(node)
    dropUnlistedDataAttrs(node, allowedAttr)
    restrictQuoteAttrs(node)
  }
  DOMPurify.addHook('afterSanitizeAttributes', afterSanitizeAttributes)
  try {
    return DOMPurify.sanitize(html, {
      ALLOWED_TAGS: allowedTags,
      ALLOWED_ATTR: allowedAttr,
      ALLOWED_URI_REGEXP,
    })
  } finally {
    DOMPurify.removeHook('afterSanitizeAttributes')
  }
}
