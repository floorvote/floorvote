import { useEffect, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/api'
import { Wordmark } from '../components/Wordmark'
import { renderLegalMarkdown } from '../lib/legalMarkdown'
import { usePageTitle } from '../hooks/usePageTitle'
import { PRODUCT_NAME } from '../../../shared/brand'
import { color, fontSize, radius, shadow } from '../styles/tokens'

interface Props {
  title: string
  document: 'terms' | 'privacy'
}

export function LegalPage({ title, document }: Props) {
  usePageTitle(title)
  const [params] = useSearchParams()
  const revision = params.get('revision')
  const query = '?' + new URLSearchParams({ document, ...(revision ? { revision } : {}) })
  const [result, setResult] = useState<{ query: string; content?: string; status?: number }>()
  useEffect(() => {
    let live = true
    async function load() {
      try {
        const row = await apiFetch<{ content: string }>('/auth/legal' + query).catch(error => {
          if (error?.status !== 401) throw error
          return apiFetch<{ content: string }>('/auth/public-legal' + query)
        })
        if (live) setResult({ query, content: row.content })
      } catch (error) {
        if (live) setResult({ query, status: (error as { status?: number })?.status ?? 500 })
      }
    }
    void load()
    return () => { live = false }
  }, [query])
  const current = result?.query === query ? result : undefined
  if (current?.status === 404 || current?.status === 401) return <Navigate to="/" replace />
  return (
    <div style={{ minHeight: '100vh', background: color.bgLoginPage, padding: '40px 20px' }}>
      <div style={{
        maxWidth: 760, margin: '0 auto', background: color.white,
        border: `1px solid ${color.borderDefault}`, borderRadius: radius.xl,
        boxShadow: shadow.sm, padding: '40px 48px',
      }}>
        <div style={{ marginBottom: 24 }}>
          <Link to="/" style={{ textDecoration: 'none' }}><Wordmark /></Link>
        </div>
        {!current ? <p role="status">Loading {title}…</p> : !current.content ? (
          <p role="alert">
            {current.status === 409 ? 'This document has changed. Reload the acceptance page to review it.'
              : 'Unable to load this document. Please reload to try again.'}
          </p>
        ) : <div
          style={{ fontSize: fontSize.base, color: color.textSlate, lineHeight: 1.6 }}
          dangerouslySetInnerHTML={{ __html: renderLegalMarkdown(current.content) }}
        />}
        <div style={{ marginTop: 32, paddingTop: 20, borderTop: `1px solid ${color.borderDefault}` }}>
          <Link to="/" style={{ fontSize: fontSize.sm, color: color.textMuted }}>← Back to {PRODUCT_NAME}</Link>
        </div>
      </div>
    </div>
  )
}
