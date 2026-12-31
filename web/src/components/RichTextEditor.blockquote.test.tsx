import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { color } from '../styles/tokens'

const editorSource = readFileSync(resolve(__dirname, './RichTextEditor.tsx'), 'utf8')
const blockquoteScss = readFileSync(resolve(__dirname, './tiptap-node/blockquote-node/blockquote-node.scss'), 'utf8')
const commentContentSource = readFileSync(resolve(__dirname, './CommentContent.tsx'), 'utf8')

// The composer's own rule for blockquotes inside the editor wrapper.
function composerBlockquoteRule(): string {
  return editorSource.match(/\.comment-editor-wrapper \.tiptap\.ProseMirror blockquote \{[^}]*\}/)?.[0] ?? ''
}

describe('RichTextEditor: blockquote styling', () => {
  // The editor template draws its own bar with blockquote::before
  // (and .is-empty::before), on top of the app's border-left, so a blockquote
  // showed two bars: one gray, one near-black.
  it('suppresses the template ::before bar, including the empty-blockquote variant', () => {
    expect(blockquoteScss).toMatch(/::before/) // the template bar this guards against still exists
    const rules = editorSource.match(/\.comment-editor-wrapper \.tiptap\.ProseMirror blockquote(?:\.is-empty)?::before(?:,\s*\.comment-editor-wrapper \.tiptap\.ProseMirror blockquote(?:\.is-empty)?::before)* \{[^}]*\}/g) ?? []
    expect(rules.length).toBeGreaterThan(0)
    const selectors = rules.join('\n')
    expect(selectors).toMatch(/blockquote::before/)
    expect(selectors).toMatch(/blockquote\.is-empty::before/)
    expect(selectors).toMatch(/content:\s*none|display:\s*none/)
  })

  it('outranks the template rule in specificity', () => {
    // Template: .tiptap.ProseMirror blockquote::before (0,2,2). The wrapper prefix adds a class.
    expect(editorSource).toContain('.comment-editor-wrapper .tiptap.ProseMirror blockquote::before')
  })

  it('draws the left border with the token posted comments use', () => {
    const posted = commentContentSource.match(/\.comment-html blockquote \{[^}]*border-left:\s*3px solid \$\{color\.(\w+)\}/)?.[1]
    expect(posted).toBe('borderStrong')
    const rule = composerBlockquoteRule()
    expect(rule).not.toBe('')
    expect(rule).toContain(`border-left: 3px solid \${color.${posted}}`)
    expect(rule).not.toContain('borderDefault')
  })

  it('keeps borderStrong distinct from the old borderDefault token', () => {
    expect(color.borderStrong).not.toBe(color.borderDefault)
  })
})
