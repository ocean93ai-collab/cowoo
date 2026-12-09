import type { AgentAccountAssignment, EngineAccount } from '@cowoo/shared'
import type { EngineAccountStore } from '../settings/engine-account-store.js'

export function selectEngineAccount(
  assignment: AgentAccountAssignment,
  accounts: readonly EngineAccount[],
  quota: ReadonlyMap<string, { status: string; cooldownUntil: number | null }>,
  now = Date.now()
): EngineAccount | null {
  if (assignment.mode === 'default') return null
  if (assignment.mode === 'fixed') {
    const selected = accounts.find((account) => account.id === assignment.accountId)
    if (!selected || !selected.enabled) throw new Error('The assigned engine account is unavailable.')
    return selected
  }
  const selected = accounts
    .filter((account) => {
      if (!account.enabled) return false
      const state = quota.get(account.id)
      const cooldownActive = state?.cooldownUntil != null && state.cooldownUntil > now
      if (cooldownActive) return false
      if ((state?.status === 'rate_limited' || state?.status === 'exhausted') && state.cooldownUntil == null) return false
      return true
    })
    .toSorted((a, b) => a.priority - b.priority || a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0]
  if (!selected) throw new Error('No enabled engine account is available; all accounts are rate-limited, exhausted, or cooling down.')
  return selected
}

export function resolveAssignedEngineAccount(store: EngineAccountStore, agentId: string, engine: string, now = Date.now()): EngineAccount | null {
  const assignment = store.getAssignment(agentId)
  return selectEngineAccount(
    assignment,
    store.list(engine),
    new Map(store.listQuota().map((quota) => [quota.accountId, quota])),
    now
  )
}
