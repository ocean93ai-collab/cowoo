import { describe, expect, it } from 'vitest'
import { CowooDatabase } from '../db/cowoo-database.js'
import { EngineAccountStore } from './engine-account-store.js'

describe('EngineAccountStore', () => {
  it('persists account metadata and explicit per-agent assignment', () => {
    const database = new CowooDatabase(':memory:')
    try {
      database.db
        .prepare(
          `INSERT INTO projects (id, name, repos_json, created_at, updated_at) VALUES ('p', 'P', '[]', 1, 1)`
        )
        .run()
      database.db
        .prepare(
          `INSERT INTO agents (id, scope, project_id, name, engine, transport, created_at, updated_at) VALUES ('a', 'project', 'p', 'A', 'claude', 'claude-sdk', 1, 1)`
        )
        .run()
      database.db
        .prepare(
          `INSERT INTO agents (id, scope, project_id, name, engine, transport, created_at, updated_at) VALUES ('b', 'project', 'p', 'B', 'codex', 'codex-app-server', 1, 1)`
        )
        .run()
      const store = new EngineAccountStore(database.db)
      expect(store.getAssignment('a')).toEqual({ mode: 'default' })
      const account = store.create({
        engine: 'claude',
        label: 'Work',
        profileDir: '/profiles/work',
        enabled: true,
        priority: 0
      })
      expect(store.list()).toEqual([account])
      expect(store.getQuota(account.id)).toMatchObject({ accountId: account.id, status: 'unknown' })
      expect(
        store.updateQuota({
          accountId: account.id,
          status: 'rate_limited',
          checkedAt: 10,
          cooldownUntil: 20
        })
      ).toEqual({
        accountId: account.id,
        status: 'rate_limited',
        checkedAt: 10,
        cooldownUntil: 20
      })
      expect(
        database.db
          .prepare('SELECT status FROM engine_account_quota WHERE account_id = ?')
          .get(account.id)
      ).toEqual({ status: 'rate_limited' })
      store.setAssignment('a', { mode: 'fixed', accountId: account.id })
      expect(store.getAssignment('a')).toEqual({ mode: 'fixed', accountId: account.id })
      expect(() => store.setAssignment('b', { mode: 'fixed', accountId: account.id })).toThrow(
        'Account engine must match the agent engine'
      )
      expect(() => store.setAssignment('a', { mode: 'rotate' })).not.toThrow()
      expect(store.getAssignment('a')).toEqual({ mode: 'rotate' })
      expect(store.delete(account.id)).toBe(true)
      expect(store.list()).toEqual([])
    } finally {
      database.close()
    }
  })
})
