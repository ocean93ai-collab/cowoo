import type { CodexSignInState, EngineAccount, EngineAccountQuota, EngineKind } from '@cowoo/shared'
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { FormField } from '@/components/ui/form-field'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { daemonFetch, daemonResponse, DaemonRequestError } from '@/lib/daemon-client'
import { useWorkspaceStore } from '@/state/workspace-store'
import { useEngineSettingsStore } from '@/state/engine-settings-store'
import { useEngineAccountStore } from '@/state/engine-account-store'
import { engineDisplayName } from '@cowoo/shared'

export function EngineAccountsManager() {
  const { t } = useTranslation()
  const daemon = useWorkspaceStore((s) => s.daemon)
  const accounts = useEngineAccountStore((s) => s.accounts)
  const quotas = useEngineAccountStore((s) => s.quotas)
  const setSnapshot = useEngineAccountStore((s) => s.setSnapshot)
  const [editing, setEditing] = useState<EngineAccount | null | undefined>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const closeEditor = useCallback(() => setEditing(undefined), [])
  const refresh = useCallback(async () => {
    if (!daemon) return
    try {
      const snapshot = await daemonFetch<{ accounts: EngineAccount[]; quota: EngineAccountQuota[] }>(daemon, '/api/engine-accounts')
      setSnapshot(snapshot.accounts, snapshot.quota)
      setError('')
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }, [daemon, setSnapshot])
  useEffect(() => { void refresh() }, [refresh])
  const persist = async (id: string, patch: object) => {
    if (!daemon) return
    setBusy(true)
    try {
      await daemonFetch(daemon, `/api/engine-accounts/${id}`, { method: 'PATCH', body: JSON.stringify(patch) })
      await refresh()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy(false) }
  }
  const remove = async (account: EngineAccount) => {
    if (!daemon || !window.confirm(t('settings.accountsDeleteConfirm', { label: account.label }))) return
    try { await daemonResponse(daemon, `/api/engine-accounts/${account.id}`, { method: 'DELETE' }); await refresh() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  const move = async (accounts: EngineAccount[], index: number, direction: -1 | 1) => {
    if (!daemon) return
    const current = accounts[index]
    if (!current || !accounts[index + direction]) return
    const reordered = [...accounts]
    const [moved] = reordered.splice(index, 1)
    if (!moved) return
    reordered.splice(index + direction, 0, moved)
    setBusy(true)
    try {
      for (const [priority, account] of reordered.entries()) {
        if (account.priority === priority) continue
        await daemonFetch(daemon, `/api/engine-accounts/${account.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ priority })
        })
      }
      await refresh()
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      await refresh()
      setError(message)
    }
    finally { setBusy(false) }
  }
  const grouped = new Map<EngineKind, EngineAccount[]>()
  for (const account of accounts) grouped.set(account.engine, [...(grouped.get(account.engine) ?? []), account])
  return (
    <section className="space-y-3">
      <header className="flex items-center justify-between">
        <div><h3 className="text-[15px] font-semibold">{t('settings.managedAccounts')}</h3><p className="text-xs text-muted-foreground">{t('settings.managedAccountsHint')}</p></div>
        <Button size="sm" onClick={() => setEditing(null)}><Plus className="size-3.5" />{t('settings.addAccount')}</Button>
      </header>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      {grouped.size === 0 ? <div className="rounded-xl border border-border bg-card px-4 py-6 text-center text-xs text-muted-foreground">{t('settings.noManagedAccounts')}</div> :
        [...grouped].map(([engine, unsorted]) => {
          const accounts = [...unsorted].sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)
          return <div key={engine} className="space-y-2 rounded-xl border border-border bg-card p-3">
          <h4 className="text-xs font-semibold text-muted-foreground">{engineDisplayName(engine)}</h4>
          {accounts.map((account, index) => {
            const quota = quotas.find((item) => item.accountId === account.id)
            return <div key={account.id} className="flex items-center gap-2 rounded-lg border border-border p-2.5">
              <div className="min-w-0 flex-1"><div className="truncate text-[13px] font-medium">{account.label}</div><div className="truncate font-mono text-[11px] text-muted-foreground">{account.profileDir}</div><div className="text-[11px] text-muted-foreground">{t(`settings.accountQuota.${quota?.status ?? 'unknown'}`)}{quota?.cooldownUntil ? ` · ${t('settings.cooldownUntil', { time: new Date(quota.cooldownUntil).toLocaleString() })}` : ''}</div></div>
              <Switch aria-label={t('settings.accountEnabled', { label: account.label })} checked={account.enabled} disabled={busy} onCheckedChange={(enabled) => void persist(account.id, { enabled })} />
              <div className="flex flex-col"><Button size="icon-xs" variant="ghost" aria-label={t('settings.moveAccountUp')} disabled={busy || index === 0} onClick={() => void move(accounts, index, -1)}><ArrowUp /></Button><Button size="icon-xs" variant="ghost" aria-label={t('settings.moveAccountDown')} disabled={busy || index === accounts.length - 1} onClick={() => void move(accounts, index, 1)}><ArrowDown /></Button></div>
              <Button size="icon-sm" variant="ghost" aria-label={t('common.edit')} onClick={() => setEditing(account)}><Pencil /></Button><Button size="icon-sm" variant="ghost" aria-label={t('common.delete')} onClick={() => void remove(account)}><Trash2 className="text-destructive" /></Button>
            </div>
          })}
        </div>
        })}
      {editing !== undefined && <AccountEditor account={editing} onClose={closeEditor} onSaved={refresh} />}
    </section>
  )
}

function AccountEditor({ account, onClose, onSaved }: { account: EngineAccount | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation()
  const daemon = useWorkspaceStore((s) => s.daemon)
  const engines = useEngineSettingsStore((s) => s.engines)
  const availableEngines = engines.filter((item) => item.available).map((item) => item.engine)
  const [engine, setEngine] = useState<EngineKind>(account?.engine ?? availableEngines[0] ?? 'claude')
  const [label, setLabel] = useState(account?.label ?? '')
  const [profileDir, setProfileDir] = useState(account?.profileDir ?? '')
  const [error, setError] = useState('')
  const [signInError, setSignInError] = useState('')
  const [signInBusy, setSignInBusy] = useState(false)
  const [flowId, setFlowId] = useState<string | null>(null)
  const [flowState, setFlowState] = useState<CodexSignInState | null>(null)
  const flowActive = flowState !== null && ['preparing', 'waiting_for_browser', 'verifying'].includes(flowState.status)

  useEffect(() => {
    if (!daemon || !flowId) return
    let active = true
    let timer = 0
    const poll = async () => {
      try {
        const response = await daemonFetch<{ state: CodexSignInState }>(
          daemon,
          `/api/engine-accounts/codex/sign-in/${flowId}`
        )
        if (!active) return
        setSignInError('')
        setFlowState(response.state)
        if (response.state.status === 'completed') {
          await onSaved()
          onClose()
          return
        }
        if (response.state.status === 'failed' || response.state.status === 'cancelled') return
      } catch {
        if (active) setSignInError(t('settings.codexSignInPollError'))
      }
      if (active) timer = window.setTimeout(() => void poll(), 1000)
    }
    timer = window.setTimeout(() => void poll(), 500)
    return () => { active = false; window.clearTimeout(timer) }
  }, [daemon, flowId, onClose, onSaved, t])

  const startCodexSignIn = async () => {
    if (!daemon || !label.trim()) return
    setSignInBusy(true)
    setSignInError('')
    try {
      const response = await daemonFetch<{ flowId: string; state: CodexSignInState }>(
        daemon,
        '/api/engine-accounts/codex/sign-in',
        { method: 'POST', body: JSON.stringify({ label }) }
      )
      setFlowId(response.flowId)
      setFlowState(response.state)
    } catch (failure) {
      setSignInError(
        failure instanceof DaemonRequestError && failure.status === 409
          ? t('settings.codexSignInAlreadyActive')
          : t('settings.codexSignInStartError')
      )
    } finally { setSignInBusy(false) }
  }

  const cancelCodexSignIn = async (closeAfter: boolean) => {
    if (!daemon || !flowId || !flowActive) {
      if (closeAfter) onClose()
      return
    }
    setSignInBusy(true)
    try {
      const response = await daemonFetch<{ state: CodexSignInState }>(
        daemon,
        `/api/engine-accounts/codex/sign-in/${flowId}`,
        { method: 'DELETE' }
      )
      setFlowState(response.state)
      setFlowId(null)
      if (response.state.status === 'completed') {
        await onSaved()
        onClose()
      } else if (closeAfter) onClose()
    } catch {
      setSignInError(t('settings.codexSignInCancelError'))
    } finally { setSignInBusy(false) }
  }

  const statusText = flowState && t(`settings.codexSignInStatus.${flowState.status}`, {
    detail: flowState.error ?? t('settings.codexSignInFailureFallback')
  })
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!daemon) return
    try {
      const body = { label, profileDir }
      if (account) await daemonFetch(daemon, `/api/engine-accounts/${account.id}`, { method: 'PATCH', body: JSON.stringify(body) })
      else await daemonFetch(daemon, '/api/engine-accounts', { method: 'POST', body: JSON.stringify({ ...body, engine }) })
      await onSaved(); onClose()
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
  }
  return <div className="fixed inset-0 z-50 grid place-items-center bg-background/70 p-4"><form onSubmit={(e) => void save(e)} className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 shadow-floating">
    <h3 className="text-lg font-semibold">{account ? t('settings.editAccount') : t('settings.addAccount')}</h3>
    {!account && <FormField label={t('agent.engineLabel')}><select className="h-8 rounded-md border border-input bg-muted/45 px-2 text-[13px]" value={engine} onChange={(e) => setEngine(e.target.value as EngineKind)}>{availableEngines.map((item) => <option key={item} value={item}>{engineDisplayName(item)}</option>)}</select></FormField>}
    <FormField label={t('settings.accountLabel')}><Input required maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} /></FormField>
    <FormField label={t('settings.profileDir')}><Input required value={profileDir} onChange={(e) => setProfileDir(e.target.value)} placeholder={t('settings.profileDirPlaceholder')} /></FormField>
    {!account && engine === 'codex' && <div className="space-y-2 rounded-lg border border-border bg-muted/25 p-3">
      <div><p className="text-[13px] font-medium">{t('settings.codexSignInTitle')}</p><p className="text-xs text-muted-foreground">{t('settings.codexSignInDescription')}</p></div>
      {statusText && <p role={flowState?.status === 'failed' ? 'alert' : 'status'} className="text-xs text-muted-foreground">{statusText}</p>}
      {signInError && <p role="alert" className="text-xs text-destructive">{signInError}</p>}
      {flowActive ? <Button type="button" variant="secondary" size="sm" disabled={signInBusy} onClick={() => void cancelCodexSignIn(false)}>{t('settings.codexSignInCancel')}</Button> :
        <Button type="button" size="sm" disabled={!label.trim() || signInBusy} onClick={() => void startCodexSignIn()}>{signInBusy ? t('settings.codexSignInStarting') : t('settings.codexSignInAction')}</Button>}
    </div>}
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="flex justify-end gap-2"><Button variant="ghost" disabled={signInBusy} onClick={() => flowActive ? void cancelCodexSignIn(true) : onClose()}>{t('common.cancel')}</Button><Button type="submit" disabled={flowActive || signInBusy}>{t('common.save')}</Button></div>
  </form></div>
}
