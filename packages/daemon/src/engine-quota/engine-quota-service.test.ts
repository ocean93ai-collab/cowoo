import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DaemonWsEvent, EngineQuotaSnapshot } from '@cowoo/shared'
import { resolveCowooPaths } from '../paths/cowoo-paths.js'
import { EngineSettingsStore } from '../settings/engine-settings-store.js'
import { EngineAccountStore } from '../settings/engine-account-store.js'
import { CowooDatabase } from '../db/cowoo-database.js'
import { EngineQuotaService } from './engine-quota-service.js'
import {
  makeQuotaError,
  makeQuotaSnapshot,
  type EngineQuotaFetchContext
} from '@cowoo/agent-engine'

const tempDirs: string[] = []

function createTempStore() {
  const dir = mkdtempSync(join(tmpdir(), 'cowoo-quota-test-'))
  tempDirs.push(dir)
  return new EngineSettingsStore(resolveCowooPaths(dir))
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('EngineQuotaService', () => {
  it('only marks a Claude account limited for rejected status or full utilization', () => {
    const settings = createTempStore()
    const database = new CowooDatabase(':memory:')
    try {
      const accountStore = new EngineAccountStore(database.db)
      const account = accountStore.create({
        engine: 'claude',
        label: 'Work',
        profileDir: '/profiles/work',
        priority: 0
      })
      const service = new EngineQuotaService({
        engineSettingsStore: settings,
        engineAccountStore: accountStore,
        broadcast: () => {},
        hasActiveClients: () => true,
        now: () => 20_000
      })

      service.recordAccountRateLimit('claude', account.id, {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed', utilization: 0.4 }
      })
      expect(accountStore.getQuota(account.id)?.status).toBe('unknown')
      service.recordAccountRateLimit('claude', account.id, {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed_warning', utilization: 0.99 }
      })
      expect(accountStore.getQuota(account.id)?.status).toBe('unknown')
      service.recordAccountRateLimit('claude', account.id, {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'allowed_warning', utilization: 1 }
      })
      expect(accountStore.getQuota(account.id)?.status).toBe('rate_limited')
      accountStore.updateQuota({
        accountId: account.id,
        status: 'unknown',
        checkedAt: null,
        cooldownUntil: null
      })
      service.recordAccountRateLimit('claude', account.id, {
        type: 'rate_limit_event',
        rate_limit_info: { status: 'rejected', utilization: 0.25 }
      })
      expect(accountStore.getQuota(account.id)?.status).toBe('rate_limited')
    } finally {
      database.close()
    }
  })

  it('filters snapshots by enabled engines and respects engine order', () => {
    const store = createTempStore()
    store.update('codex', { enabled: false })
    store.reorder(['antigravity', 'cursor', 'claude'])

    const service = new EngineQuotaService({
      engineSettingsStore: store,
      broadcast: () => {},
      hasActiveClients: () => true
    })

    const snapshots = service.getSnapshots()
    expect(snapshots.map((s) => s.engine)).toEqual(['antigravity', 'cursor', 'claude'])
  })

  it('deduplicates concurrent refreshes per engine (single-flight)', async () => {
    const store = createTempStore()
    let resolveFetch!: (value: EngineQuotaSnapshot) => void
    const claudeFetcher = vi.fn(
      () =>
        new Promise<EngineQuotaSnapshot>((resolve) => {
          resolveFetch = resolve
        })
    )

    const service = new EngineQuotaService({
      engineSettingsStore: store,
      broadcast: () => {},
      hasActiveClients: () => true,
      fetchers: { claude: claudeFetcher }
    })

    const p1 = service.refreshEngine('claude')
    const p2 = service.refreshEngine('claude')
    expect(claudeFetcher).toHaveBeenCalledTimes(1)

    resolveFetch(
      makeQuotaSnapshot('claude', 'ok', {
        session: { usedPercent: 20, windowMinutes: 300, resetsAt: null },
        updatedAt: 1000
      })
    )
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.session?.usedPercent).toBe(20)
    expect(r2.session?.usedPercent).toBe(20)
  })

  it('skips automatic refresh during retryAt backoff, but allows manual refresh', async () => {
    const store = createTempStore()
    let nowMs = 10_000
    const codexFetcher = vi
      .fn()
      .mockResolvedValueOnce(
        makeQuotaError('codex', 'rate_limited', 'Limited', nowMs, { retryAt: 60_000 })
      )
      .mockResolvedValueOnce(
        makeQuotaSnapshot('codex', 'ok', {
          session: { usedPercent: 15, windowMinutes: 300, resetsAt: null },
          updatedAt: 20_000
        })
      )

    const service = new EngineQuotaService({
      engineSettingsStore: store,
      broadcast: () => {},
      hasActiveClients: () => true,
      now: () => nowMs,
      fetchers: { codex: codexFetcher }
    })

    await service.refreshEngine('codex', { manual: false })
    expect(codexFetcher).toHaveBeenCalledTimes(1)

    nowMs = 20_000
    await service.refreshEngine('codex', { manual: false })
    expect(codexFetcher).toHaveBeenCalledTimes(1)

    await service.refreshEngine('codex', { manual: true })
    expect(codexFetcher).toHaveBeenCalledTimes(2)
    expect(service.getSnapshots().find((s) => s.engine === 'codex')?.status).toBe('ok')
  })

  it('broadcasts live quota updates and preserves last-known windows on transient error', async () => {
    const store = createTempStore()
    const events: DaemonWsEvent[] = []
    const claudeFetcher = vi.fn(async () => makeQuotaError('claude', 'network', 'Offline', 2000))

    const service = new EngineQuotaService({
      engineSettingsStore: store,
      broadcast: (event) => events.push(event),
      hasActiveClients: () => true,
      now: () => 2000,
      fetchers: { claude: claudeFetcher }
    })

    service.recordLiveQuota('claude', {
      session: { usedPercent: 45, windowMinutes: 300, resetsAt: 9000 }
    })
    expect(events.at(-1)?.kind).toBe('engine_quota_updated')

    const afterError = await service.refreshEngine('claude', { manual: true })
    expect(afterError.status).toBe('error')
    expect(afterError.session?.usedPercent).toBe(45)
  })

  it('refreshes each account with its own profile directory and stores exhaustion', async () => {
    const settings = createTempStore()
    const database = new CowooDatabase(':memory:')
    try {
      const accountStore = new EngineAccountStore(database.db)
      const account = accountStore.create({
        engine: 'claude',
        label: 'Work',
        profileDir: '/profiles/work',
        enabled: true,
        priority: 0
      })
      const fetcher = vi.fn(async (context: EngineQuotaFetchContext) =>
        makeQuotaSnapshot('claude', 'ok', {
          session: {
            usedPercent: context.env?.CLAUDE_CONFIG_DIR === '/profiles/work' ? 100 : 10,
            windowMinutes: 300,
            resetsAt: 50_000
          },
          updatedAt: 10_000
        })
      )
      const events: DaemonWsEvent[] = []
      const service = new EngineQuotaService({
        engineSettingsStore: settings,
        engineAccountStore: accountStore,
        broadcast: (event) => events.push(event),
        hasActiveClients: () => true,
        now: () => 10_000,
        fetchers: { claude: fetcher }
      })

      await service.refreshEngine('claude', { manual: true })
      expect(fetcher).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          env: expect.objectContaining({ CLAUDE_CONFIG_DIR: '/profiles/work' })
        })
      )
      expect(accountStore.getQuota(account.id)).toMatchObject({
        status: 'exhausted',
        cooldownUntil: 50_000
      })
      expect(events.some((event) => event.kind === 'engine_account_quota_updated')).toBe(true)
    } finally {
      database.close()
    }
  })
})
