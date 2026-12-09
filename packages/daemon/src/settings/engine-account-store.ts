import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  AgentAccountAssignmentSchema,
  EngineAccountSchema,
  EngineAccountQuotaSchema,
  type AgentAccountAssignment,
  type CreateEngineAccountInput,
  type EngineAccount,
  type EngineAccountQuota,
  type UpdateEngineAccountInput
} from '@cowoo/shared'

interface AccountRow {
  id: string; engine: string; label: string; profile_dir: string; enabled: number
  priority: number; created_at: number; updated_at: number
}

function mapAccount(row: AccountRow): EngineAccount {
  return EngineAccountSchema.parse({
    id: row.id, engine: row.engine, label: row.label, profileDir: row.profile_dir,
    enabled: Boolean(row.enabled), priority: row.priority, createdAt: row.created_at, updatedAt: row.updated_at
  })
}

export class EngineAccountStore {
  constructor(private readonly db: DatabaseSync) {}

  list(engine?: string): EngineAccount[] {
    const rows = engine
      ? this.db.prepare('SELECT * FROM engine_accounts WHERE engine = ? ORDER BY priority, created_at, id').all(engine)
      : this.db.prepare('SELECT * FROM engine_accounts ORDER BY engine, priority, created_at, id').all()
    return (rows as unknown as AccountRow[]).map(mapAccount)
  }

  get(id: string): EngineAccount | null {
    const row = this.db.prepare('SELECT * FROM engine_accounts WHERE id = ?').get(id) as AccountRow | undefined
    return row ? mapAccount(row) : null
  }

  getQuota(accountId: string): EngineAccountQuota | null {
    const row = this.db.prepare('SELECT account_id, status, checked_at, cooldown_until FROM engine_account_quota WHERE account_id = ?').get(accountId) as
      | { account_id: string; status: EngineAccountQuota['status']; checked_at: number | null; cooldown_until: number | null }
      | undefined
    return row ? EngineAccountQuotaSchema.parse({ accountId: row.account_id, status: row.status, checkedAt: row.checked_at, cooldownUntil: row.cooldown_until }) : null
  }

  listQuota(): EngineAccountQuota[] {
    const rows = this.db.prepare('SELECT account_id, status, checked_at, cooldown_until FROM engine_account_quota').all() as unknown as Array<{
      account_id: string; status: EngineAccountQuota['status']; checked_at: number | null; cooldown_until: number | null
    }>
    return rows.map((row) => EngineAccountQuotaSchema.parse({ accountId: row.account_id, status: row.status, checkedAt: row.checked_at, cooldownUntil: row.cooldown_until }))
  }

  updateQuota(input: EngineAccountQuota): EngineAccountQuota {
    const quota = EngineAccountQuotaSchema.parse(input)
    this.db.prepare(`INSERT INTO engine_account_quota (account_id, status, checked_at, cooldown_until) VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET status = excluded.status, checked_at = excluded.checked_at, cooldown_until = excluded.cooldown_until`)
      .run(quota.accountId, quota.status, quota.checkedAt, quota.cooldownUntil)
    return quota
  }

  create(input: CreateEngineAccountInput): EngineAccount {
    const now = Date.now()
    const id = randomUUID()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`INSERT INTO engine_accounts (id, engine, label, profile_dir, enabled, priority, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(id, input.engine, input.label, input.profileDir, input.enabled === false ? 0 : 1, input.priority ?? 0, now, now)
      this.db.prepare('INSERT INTO engine_account_quota (account_id) VALUES (?)').run(id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.get(id)!
  }

  update(id: string, input: UpdateEngineAccountInput): EngineAccount | null {
    const current = this.get(id)
    if (!current) return null
    const next = { ...current, ...input, updatedAt: Date.now() }
    this.db.prepare('UPDATE engine_accounts SET engine = ?, label = ?, profile_dir = ?, enabled = ?, priority = ?, updated_at = ? WHERE id = ?')
      .run(next.engine, next.label, next.profileDir, next.enabled ? 1 : 0, next.priority, next.updatedAt, id)
    return this.get(id)
  }

  delete(id: string): boolean {
    const removeAssignments = this.db.prepare("UPDATE agent_account_assignments SET mode = 'default', account_id = NULL, updated_at = ? WHERE account_id = ?")
    const removeAccount = this.db.prepare('DELETE FROM engine_accounts WHERE id = ?')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      removeAssignments.run(Date.now(), id)
      const removed = Number(removeAccount.run(id).changes) > 0
      this.db.exec('COMMIT')
      return removed
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  getAssignment(agentId: string): AgentAccountAssignment {
    const row = this.db.prepare('SELECT mode, account_id FROM agent_account_assignments WHERE agent_id = ?').get(agentId) as
      | { mode: 'default' | 'fixed' | 'rotate'; account_id: string | null }
      | undefined
    return row ? AgentAccountAssignmentSchema.parse(row.mode === 'fixed' ? { mode: row.mode, accountId: row.account_id } : { mode: row.mode }) : { mode: 'default' }
  }

  setAssignment(agentId: string, assignment: AgentAccountAssignment): void {
    const agent = this.db.prepare('SELECT engine FROM agents WHERE id = ?').get(agentId) as { engine: string } | undefined
    if (!agent) throw new Error('Agent not found')
    if (assignment.mode === 'fixed') {
      const account = this.db.prepare('SELECT engine FROM engine_accounts WHERE id = ?').get(assignment.accountId) as { engine: string } | undefined
      if (!account) throw new Error('Engine account not found')
      if (account.engine !== agent.engine) throw new Error('Account engine must match the agent engine')
    }
    this.db.prepare(`INSERT INTO agent_account_assignments (agent_id, mode, account_id, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(agent_id) DO UPDATE SET mode = excluded.mode, account_id = excluded.account_id, updated_at = excluded.updated_at`)
      .run(agentId, assignment.mode, assignment.mode === 'fixed' ? assignment.accountId : null, Date.now())
  }
}
