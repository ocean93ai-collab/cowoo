import type { DaemonRuntimeInfo, EngineAccount, EngineAccountQuota } from '@cowoo/shared'
import { create } from 'zustand'
import { daemonFetch } from '@/lib/daemon-client'

interface EngineAccountState {
  accounts: EngineAccount[]
  quotas: EngineAccountQuota[]
  setSnapshot(accounts: EngineAccount[], quotas: EngineAccountQuota[]): void
  upsertQuota(quota: EngineAccountQuota): void
  loadFromDaemon(daemon: DaemonRuntimeInfo): Promise<void>
}

export const useEngineAccountStore = create<EngineAccountState>((set) => ({
  accounts: [],
  quotas: [],

  setSnapshot(accounts, quotas) {
    set({ accounts, quotas })
  },

  upsertQuota(quota) {
    set((state) => ({
      quotas: [...state.quotas.filter((item) => item.accountId !== quota.accountId), quota]
    }))
  },

  async loadFromDaemon(daemon) {
    const snapshot = await daemonFetch<{ accounts: EngineAccount[]; quota: EngineAccountQuota[] }>(
      daemon,
      '/api/engine-accounts'
    )
    set({ accounts: snapshot.accounts, quotas: snapshot.quota })
  }
}))
