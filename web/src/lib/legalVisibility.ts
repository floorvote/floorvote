import { useEffect, useState } from 'react'
import { apiFetch } from './api'

interface Publication {
  termsHash: string | null
  privacyHash: string | null
  termsUpdated: string | null
}

export function useLegalDocuments(demo: boolean, audience: 'public' | 'member' = 'member') {
  const [publication, setPublication] = useState<Publication | null>()
  useEffect(() => {
    if (demo) return
    let live = true
    async function load() {
      try {
        const result = await apiFetch<Publication>(audience === 'public' ? '/auth/public-legal' : '/auth/legal')
        if (live) setPublication(result)
      } catch {
        if (live) setPublication(null)
      }
    }
    void load()
    return () => { live = false }
  }, [demo, audience])
  return {
    publication,
    showTerms: !demo && !!publication?.termsHash,
    showPrivacy: !demo && !!publication?.privacyHash,
  }
}
