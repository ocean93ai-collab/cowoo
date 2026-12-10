import {
  isQuotaSupportedEngine,
  QUOTA_SUPPORTED_ENGINES,
  type AllEngineCliSettings,
  type DaemonWsEvent,
  type EngineQuotaSnapshot,
  type QuotaSupportedEngine
} from '@cowoo/shared'
import type { EngineSettingsStore } from '../settings/engine-settings-store.js'
import type { EngineAccountStore } from '../settings/engine-account-store.js'
import {
  clearClaudeRejectedTokenCache,
  clearCursorRejectedTokenCache,
  fetchAntigravityQuota,
  fetchClaudeQuota,
  fetchCodexQuota,
  fetchCursorQuota,
  makeQuotaSnapshot,
  type EngineQuotaFetchContext
} from '@cowoo/agent-engine'

const DEFAULT_POLL_INTERVAL_MS = 5 * 60_000
const INITIAL_FETCH_DELAY_MS = 2_000
const MANUAL_REFRESH_COOLDOWN_MS = 10_000

export type QuotaFetcher = (ctx: EngineQuotaFetchContext) => Promise<EngineQuotaSnapshot>

export interface EngineQuotaServiceDeps {
  readonly engineSettingsStore: EngineSettingsStore
  readonly engineAccountStore?: EngineAccountStore
  readonly broadcast: (event: DaemonWsEvent) => void
  readonly hasActiveClients: () => boolean
  readonly fetchers?: Partial<Record<QuotaSupportedEngine, QuotaFetcher>>
  readonly now?: () => number
  readonly pollIntervalMs?: number
  readonly initialDelayMs?: number
}

export class EngineQuotaService {
  private readonly snapshots = new Map<QuotaSupportedEngine, EngineQuotaSnapshot>()
  private readonly inFlight = new Map<QuotaSupportedEngine, Promise<EngineQuotaSnapshot>>()
  private readonly lastManualRefreshAt = new Map<QuotaSupportedEngine, number>()
  private readonly fetchers: Record<QuotaSupportedEngine, QuotaFetcher>
  private readonly now: () => number
  private readonly pollIntervalMs: number
  private readonly initialDelayMs: number
  private initialTimer: ReturnType<typeof setTimeout> | null = null
  private pollTimer: ReturnType<typeof setInterval> | null = null
  private disposed = false

  constructor(private readonly deps: EngineQuotaServiceDeps) {
    this.now = deps.now ?? Date.now
    this.pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.initialDelayMs = deps.initialDelayMs ?? INITIAL_FETCH_DELAY_MS
    this.fetchers = {
      claude: deps.fetchers?.claude ?? fetchClaudeQuota,
      codex: deps.fetchers?.codex ?? fetchCodexQuota,
      antigravity: deps.fetchers?.antigravity ?? fetchAntigravityQuota,
      cursor: deps.fetchers?.cursor ?? fetchCursorQuota
    }
    for (const engine of QUOTA_SUPPORTED_ENGINES) {
      this.snapshots.set(engine, makeQuotaSnapshot(engine, 'idle'))
    }
  }

  start(): void {
    this.stop()
    this.disposed = false
    this.initialTimer = setTimeout(() => {
      this.initialTimer = null
      if (!this.disposed) {
        void this.refreshAll({ manual: false })
      }
    }, this.initialDelayMs)
    this.initialTimer.unref?.()

    this.pollTimer = setInterval(() => {
      if (!this.disposed && this.deps.hasActiveClients()) {
        void this.refreshAll({ manual: false })
      }
    }, this.pollIntervalMs)
    this.pollTimer.unref?.()
  }

  stop(): void {
    this.disposed = true
    if (this.initialTimer) {
      clearTimeout(this.initialTimer)
      this.initialTimer = null
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }

  getEnabledEngines(): QuotaSupportedEngine[] {
    const all: AllEngineCliSettings = this.deps.engineSettingsStore.getAll()
    const enabled: QuotaSupportedEngine[] = []
    for (const [engine, settings] of Object.entries(all)) {
      if (settings.enabled && isQuotaSupportedEngine(engine)) {
        enabled.push(engine)
      }
    }
    return enabled
  }

  getSnapshots(): EngineQuotaSnapshot[] {
    return this.getEnabledEngines().map(
      (engine) => this.snapshots.get(engine) ?? makeQuotaSnapshot(engine, 'idle')
    )
  }

  recordLiveQuota(
    engine: QuotaSupportedEngine,
    patch: Partial<Pick<EngineQuotaSnapshot, 'session' | 'weekly' | 'buckets' | 'planLabel'>>
  ): void {
    const current = this.snapshots.get(engine) ?? makeQuotaSnapshot(engine, 'idle')
    const next: EngineQuotaSnapshot = {
      ...current,
      status: 'ok',
      session: patch.session !== undefined ? patch.session : current.session,
      weekly: patch.weekly !== undefined ? patch.weekly : current.weekly,
      buckets: patch.buckets !== undefined ? patch.buckets : current.buckets,
      planLabel: patch.planLabel !== undefined ? patch.planLabel : current.planLabel,
      errorCode: null,
      errorMessage: null,
      retryAt: null,
      updatedAt: this.now()
    }
    this.snapshots.set(engine, next)
    this.emitSnapshots()
  }

  recordAccountRateLimit(engine: 'claude' | 'codex', accountId: string, payload: unknown): void {
    const raw = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const info = (
      raw.rate_limit_info && typeof raw.rate_limit_info === 'object' ? raw.rate_limit_info : raw
    ) as Record<string, unknown>
    const rateLimits = (
      raw.rateLimits && typeof raw.rateLimits === 'object' ? raw.rateLimits : raw
    ) as Record<string, unknown>
    const windows = engine === 'claude' ? [info] : [rateLimits.primary, rateLimits.secondary]
    const claudeStatus = info.status
    const claudeUtilization = Number(info.utilization)
    const claudeUtilizationPercent =
      claudeUtilization <= 1 ? claudeUtilization * 100 : claudeUtilization
    const limited =
      engine === 'claude'
        ? claudeStatus === 'rejected' ||
          (Number.isFinite(claudeUtilizationPercent) && claudeUtilizationPercent >= 100)
        : windows.some(
            (window) =>
              window &&
              typeof window === 'object' &&
              Number((window as Record<string, unknown>).usedPercent) >= 100
          )
    if (!limited) return
    const resets = windows
      .map((window) => {
        if (!window || typeof window !== 'object') return null
        const value = (window as Record<string, unknown>).resetsAt
        if (typeof value === 'number') return value > 10_000_000_000 ? value : value * 1000
        if (typeof value === 'string') return Date.parse(value) || null
        return null
      })
      .filter((value): value is number => value !== null && value > this.now())
    this.updateAccountQuota(accountId, 'rate_limited', resets.length ? Math.min(...resets) : null)
  }

  private updateAccountQuota(
    accountId: string,
    status: 'unknown' | 'available' | 'rate_limited' | 'exhausted',
    cooldownUntil: number | null
  ): void {
    const store = this.deps.engineAccountStore
    if (!store) return
    const quota = store.updateQuota({ accountId, status, checkedAt: this.now(), cooldownUntil })
    this.deps.broadcast({ kind: 'engine_account_quota_updated', quota })
  }

  onSettingsChanged(): void {
    this.emitSnapshots()
    for (const engine of this.getEnabledEngines()) {
      const current = this.snapshots.get(engine)
      if (current?.status === 'idle') {
        void this.refreshEngine(engine, { manual: false })
      }
    }
  }

  async refreshAll(options: { manual?: boolean } = {}): Promise<EngineQuotaSnapshot[]> {
    const enabled = this.getEnabledEngines()
    await Promise.all(enabled.map((engine) => this.refreshEngine(engine, options)))
    return this.getSnapshots()
  }

  async refreshEngine(
    engine: QuotaSupportedEngine,
    options: { manual?: boolean } = {}
  ): Promise<EngineQuotaSnapshot> {
    const manual = options.manual === true
    const existing = this.inFlight.get(engine)
    if (existing) return existing

    const now = this.now()
    const current = this.snapshots.get(engine) ?? makeQuotaSnapshot(engine, 'idle')

    if (!manual && current.retryAt !== null && now < current.retryAt) {
      return current
    }

    if (manual) {
      const lastManual = this.lastManualRefreshAt.get(engine)
      if (
        lastManual !== undefined &&
        now - lastManual < MANUAL_REFRESH_COOLDOWN_MS &&
        current.status !== 'idle'
      ) {
        return current
      }
      this.lastManualRefreshAt.set(engine, now)
      if (engine === 'claude') {
        clearClaudeRejectedTokenCache()
      } else if (engine === 'cursor') {
        clearCursorRejectedTokenCache()
      }
    }

    const settings = this.deps.engineSettingsStore.get(engine)
    const fetchingSnapshot: EngineQuotaSnapshot = {
      ...current,
      status: 'fetching',
      ...(manual ? { retryAt: null } : {})
    }
    this.snapshots.set(engine, fetchingSnapshot)
    this.emitSnapshots()

    const promise = (async () => {
      try {
        const result = await this.fetchers[engine]({
          executableOverride: settings.executableOverride,
          env: settings.env,
          now: this.now
        })
        const accounts =
          this.deps.engineAccountStore?.list(engine).filter((account) => account.enabled) ?? []
        await Promise.all(
          accounts.map(async (account) => {
            const profileVariable =
              engine === 'claude' ? 'CLAUDE_CONFIG_DIR' : engine === 'codex' ? 'CODEX_HOME' : null
            if (!profileVariable) return
            try {
              const accountResult = await this.fetchers[engine]({
                executableOverride: settings.executableOverride,
                env: { ...settings.env, [profileVariable]: account.profileDir },
                now: this.now
              })
              if (accountResult.status !== 'ok') {
                this.updateAccountQuota(account.id, 'unknown', null)
                return
              }
              const windows = [
                accountResult.session,
                accountResult.weekly,
                ...accountResult.buckets
              ].filter(Boolean)
              const exhausted = windows.some((window) => window!.usedPercent >= 100)
              const cooldowns = windows
                .map((window) => window!.resetsAt)
                .filter((time): time is number => time !== null && time > this.now())
              this.updateAccountQuota(
                account.id,
                exhausted ? 'exhausted' : 'available',
                exhausted && cooldowns.length ? Math.min(...cooldowns) : null
              )
            } catch {
              this.updateAccountQuota(account.id, 'unknown', null)
            }
          })
        )
        // Keep previous windows when a refresh fails transiently so the user retains last-known data.
        const merged: EngineQuotaSnapshot =
          result.status === 'error' &&
          (current.session || current.weekly || current.buckets.length > 0)
            ? {
                ...result,
                session: result.session ?? current.session,
                weekly: result.weekly ?? current.weekly,
                buckets: result.buckets.length > 0 ? result.buckets : current.buckets,
                accountLabel: result.accountLabel ?? current.accountLabel,
                planLabel: result.planLabel ?? current.planLabel
              }
            : result
        this.snapshots.set(engine, merged)
        this.emitSnapshots()
        return merged
      } catch (error) {
        const fallback = makeQuotaSnapshot(engine, 'error', {
          session: current.session,
          weekly: current.weekly,
          buckets: current.buckets,
          accountLabel: current.accountLabel,
          planLabel: current.planLabel,
          errorCode: 'unknown',
          errorMessage: error instanceof Error ? error.message : String(error),
          updatedAt: this.now()
        })
        this.snapshots.set(engine, fallback)
        this.emitSnapshots()
        return fallback
      } finally {
        this.inFlight.delete(engine)
      }
    })()

    this.inFlight.set(engine, promise)
    return promise
  }

  private emitSnapshots(): void {
    if (this.disposed) return
    this.deps.broadcast({
      kind: 'engine_quota_updated',
      quotas: this.getSnapshots()
    })
  }
}
