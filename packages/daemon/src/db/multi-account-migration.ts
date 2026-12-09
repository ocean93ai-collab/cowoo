import type { DatabaseSync } from 'node:sqlite'

export function migrateMultiAccount(db: DatabaseSync): void {
  if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = 25').get()) return
  db.exec(`
    CREATE TABLE engine_accounts (
      id TEXT PRIMARY KEY,
      engine TEXT NOT NULL,
      label TEXT NOT NULL,
      profile_dir TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX idx_engine_accounts_engine_order ON engine_accounts(engine, priority, created_at);
    CREATE TABLE engine_account_quota (
      account_id TEXT PRIMARY KEY REFERENCES engine_accounts(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'unknown',
      checked_at INTEGER,
      cooldown_until INTEGER
    );
    CREATE TABLE agent_account_assignments (
      agent_id TEXT PRIMARY KEY REFERENCES agents(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK (mode IN ('default', 'fixed', 'rotate')),
      account_id TEXT REFERENCES engine_accounts(id) ON DELETE SET NULL,
      updated_at INTEGER NOT NULL,
      CHECK ((mode = 'fixed' AND account_id IS NOT NULL) OR (mode != 'fixed' AND account_id IS NULL))
    );
    ALTER TABLE thread_agent_sessions ADD COLUMN account_id TEXT REFERENCES engine_accounts(id) ON DELETE SET NULL;
  `)
  db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (25, ?)').run(Date.now())
}
