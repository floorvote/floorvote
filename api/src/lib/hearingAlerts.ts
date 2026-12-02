import type { AppDb, Env } from '../types'

export type AlertWindowInput = { recordedAt: Date; date: string | null; time: string | null; state: string | null }

export function inAlertWindow(_input: AlertWindowInput, _fallbackZone?: string): boolean {
  return undefined as unknown as boolean
}

export async function runHearingAlerts(_env: Env, _db: AppDb, _opts: { now?: Date } = {}): Promise<unknown> {
  return undefined
}
