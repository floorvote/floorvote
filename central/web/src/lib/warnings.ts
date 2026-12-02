/**
 * A warning from GET /admin/dash/health. `tenantId` says a warning is about one tenant. `tenants` carries a
 * per-tenant sentence for a warning that covers several, whose own `sentence` combines them for the warning box.
 */
export type Warning = {
  kind: string
  sentence: string
  link: string
  tenantId?: string
  tenants?: { tenantId: string; sentence: string }[]
}

/** What a tenant's row should say about the warnings that belong to it, in the order the endpoint listed them. */
export function warningSentences(warnings: Warning[], tenantId: string): string[] {
  return warnings.flatMap(w => {
    if (w.tenantId === tenantId) return [w.sentence]
    return (w.tenants ?? []).filter(t => t.tenantId === tenantId).map(t => t.sentence)
  })
}
