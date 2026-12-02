/** A warning from GET /admin/dash/health. `tenantId` or `tenantIds` say which tenant rows it belongs to. */
export type Warning = { kind: string; sentence: string; link: string; tenantId?: string; tenantIds?: string[] }

/** The sentences of every warning that belongs to this tenant, in the order the endpoint listed them. */
export function warningSentences(warnings: Warning[], tenantId: string): string[] {
  return warnings
    .filter(w => w.tenantId === tenantId || w.tenantIds?.includes(tenantId))
    .map(w => w.sentence)
}
