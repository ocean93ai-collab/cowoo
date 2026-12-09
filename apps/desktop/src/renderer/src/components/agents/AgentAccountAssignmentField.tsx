import type { AgentAccountAssignment, EngineAccount, EngineAccountQuota, EngineKind } from '@cowoo/shared'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FormField } from '@/components/ui/form-field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { daemonFetch } from '@/lib/daemon-client'
import { useWorkspaceStore } from '@/state/workspace-store'

type AccountList = { accounts: EngineAccount[]; quota: EngineAccountQuota[] }
const EMPTY: AccountList = { accounts: [], quota: [] }
const DEFAULT: AgentAccountAssignment = { mode: 'default' }

export function AgentAccountAssignmentField({ agentId, engine }: { agentId: string; engine?: EngineKind }) {
  const { t } = useTranslation()
  const daemon = useWorkspaceStore((s) => s.daemon)
  const [list, setList] = useState(EMPTY)
  const [assignment, setAssignment] = useState<AgentAccountAssignment>(DEFAULT)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!daemon) return
    let active = true
    void Promise.all([
      daemonFetch<AccountList>(daemon, '/api/engine-accounts'),
      daemonFetch<{ assignment: AgentAccountAssignment }>(daemon, `/api/agents/${agentId}/account-assignment`)
    ]).then(([accounts, result]) => {
      if (active) { setList(accounts); setAssignment(result.assignment) }
    }).catch((e) => { if (active) setError(e instanceof Error ? e.message : String(e)) })
    return () => { active = false }
  }, [daemon, agentId])
  const accounts = list.accounts.filter((account) => account.enabled && account.engine === engine)
  const value = assignment.mode === 'fixed' ? `fixed:${assignment.accountId}` : assignment.mode
  const update = async (next: string) => {
    if (!daemon) return
    const nextAssignment: AgentAccountAssignment = next.startsWith('fixed:')
      ? { mode: 'fixed', accountId: next.slice(6) }
      : { mode: next as 'default' | 'rotate' }
    setAssignment(nextAssignment)
    try {
      const result = await daemonFetch<{ assignment: AgentAccountAssignment }>(daemon, `/api/agents/${agentId}/account-assignment`, {
        method: 'PUT', body: JSON.stringify(nextAssignment)
      })
      setAssignment(result.assignment); setError('')
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  return <div className="space-y-2">
    <FormField label={t('agent.accountAssignment')}>
      <Select value={value} onValueChange={(next) => void update(next)}>
        <SelectTrigger aria-label={t('agent.accountAssignment')}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="default">{t('agent.accountDefault')}</SelectItem>
          <SelectItem value="rotate" disabled={!accounts.length}>{t('agent.accountRotate')}</SelectItem>
          {accounts.map((account) => <SelectItem key={account.id} value={`fixed:${account.id}`}>{t('agent.accountFixed', { label: account.label })}</SelectItem>)}
        </SelectContent>
      </Select>
    </FormField>
    {assignment.mode === 'fixed' && <AccountStatus account={list.accounts.find((item) => item.id === assignment.accountId)} quota={list.quota.find((item) => item.accountId === assignment.accountId)} />}
    {assignment.mode === 'rotate' && <p className="text-xs text-muted-foreground">{t('agent.accountRotateHint', { count: accounts.length })}</p>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
  </div>
}

function AccountStatus({ account, quota }: { account?: EngineAccount; quota?: EngineAccountQuota }) {
  const { t } = useTranslation()
  if (!account) return <p className="text-xs text-muted-foreground">{t('agent.accountMissing')}</p>
  return <p className="text-xs text-muted-foreground">{t('agent.accountCurrent', { label: account.label })} · {t(`settings.accountQuota.${quota?.status ?? 'unknown'}`)}{quota?.cooldownUntil ? ` · ${t('settings.cooldownUntil', { time: new Date(quota.cooldownUntil).toLocaleString() })}` : ''}</p>
}
