import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { apiFetch } from '../lib/api'
import type { Attribution } from '../../../shared/dataAttribution'
import type { AttachmentLimits } from '../lib/attachments'
import { setDemoOffsetDays } from '../lib/time'
import { applyDemoBootstrap } from '../lib/demoBootstrap'
import { setDemoDate } from '../lib/calendarGrid'

export interface OperatorConfig {
  name: string
  url: string
  contactEmails: string[]
  /**
   * Operator's own source offer, overriding the SOURCE_URL constant. Three
   * states, so this is deliberately optional rather than defaulted to '':
   * absent = use the built-in default, a URL = the operator's published source,
   * '' = the operator has none to offer. See OperatorBranding.
   */
  sourceUrl?: string
}

import type { DemoTourClosing, DemoTourStop, DemoWelcomeFacts } from '../../../shared/demoGuide'

export interface AppConfig {
  associationName?: string
  states: string[]
  multiState?: boolean
  modules?: Record<string, boolean>
  orgNoun?: string
  positionVocabulary?: string[]
  tagTaxonomy?: string[]
  instanceDomains?: Record<string, string>
  demoLocked?: boolean
  demoBanner?: string
  /** The Demo date (YYYY-MM-DD) of a demo whose seed declares one. Absent on every other instance. */
  demoDate?: string
  /** Whole days from the demo date to today. Present with `demoDate`, and the web's relative times measure from the real clock minus it (lib/time.ts). */
  demoOffsetDays?: number
  /** What a dated demo's welcome adds about its organization (#1284). Absent when the seed has none. Read through lib/demoGuide.ts, which validates it. */
  demoWelcome?: DemoWelcomeFacts
  /** The stops of a dated demo's tour (#1284). Absent when the seed has none, so the welcome offers no tour. */
  demoTour?: DemoTourStop[]
  /** The card after a dated demo's tour (#1284). Absent when the seed has none, so Done just ends the tour. */
  demoTourClosing?: DemoTourClosing
  operator?: OperatorConfig
  /**
   * The providers the covered states' data comes from, each with the credit it
   * declares. The footer credits every one. Absent until central has named
   * them: the footer then credits LegiScan, and the Stage filter stays shown.
   */
  attribution?: Attribution
  /** Where central's admin dashboard lives, once central has said. Absent = unknown, so don't link to it. */
  centralDashboardUrl?: string
  accountDeletionEnabled?: boolean
  /** The admin's "Send email to members" switch. Missing (an older API, or a failed config read) reads as on. */
  notificationEmailsEnabled?: boolean
  /** The day the week ahead email goes out, 0 (Sunday) to 6 (Saturday). Friday when an admin never chose one. */
  weekAheadDay?: number
  /** Comment attachments (#465): their limits, or null while off (no bucket bound, or a demo). */
  attachments?: AttachmentLimits | null
  /** Comments and member votes (#1172): false when the operator turned them off for this instance. Missing (an older API) reads as on. */
  discussion?: boolean
  /**
   * What each covered state's data can do, by state, from the provider central
   * reads it from. A state left out has none. Gate features on these, never on
   * a state's name.
   */
  capabilities?: Record<string, StateCapabilities>
}

export interface StateCapabilities {
  /** The legislature's own calendar (hearings without bills) reaches the instance's calendar. */
  bodyEvents: boolean
  /** Bills carry deadlines as calendar entries. */
  deadlines: boolean
  /** What members call the body that holds those events ("Council"), when the provider names one. */
  bodyName?: string
}

interface ConfigValue {
  config: AppConfig | null
  multiState: boolean
  loading: boolean
  /** Change app settings in place after an admin saves them, so the rest of the app follows without a reload. */
  patchConfig?: (patch: Partial<AppConfig>) => void
}

export const ConfigContext = createContext<ConfigValue>({ config: null, multiState: false, loading: true })

export function ConfigProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [loading, setLoading] = useState(true)
  // A dated demo's page carries its offset (lib/demoBootstrap.ts): the display clock is right from the first render.
  useState(applyDemoBootstrap)
  useEffect(() => {
    apiFetch<AppConfig>('/config')
      .then((c) => {
        // Before the state update, so what renders next already reads against the demo's now.
        setDemoOffsetDays(c.demoOffsetDays)
        setDemoDate(c.demoDate)
        setConfig(c)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])
  const patchConfig = useCallback((patch: Partial<AppConfig>) => {
    setConfig((c) => (c ? { ...c, ...patch } : c))
  }, [])
  const multiState = config?.multiState ?? false
  return <ConfigContext value={{ config, multiState, loading, patchConfig }}>{children}</ConfigContext>
}

export function useConfig(): ConfigValue {
  return useContext(ConfigContext)
}
export function useMultiState(): boolean {
  return useContext(ConfigContext).multiState
}
