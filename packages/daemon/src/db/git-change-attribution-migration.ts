import type { DatabaseSync } from 'node:sqlite'
import { withTransaction } from './row-mappers.js'

export function migrateGitChangeAttributions(db: DatabaseSync): void {
  withTransaction(db, () => {
    if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = 19').get()) return
    db.exec(`
      CREATE TABLE IF NOT EXISTS git_change_attributions (
        id             TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        repo_realpath  TEXT NOT NULL,
        file_path      TEXT NOT NULL,
        head_sha       TEXT NOT NULL,
        author_kind    TEXT NOT NULL,
        agent_id       TEXT REFERENCES agents(id) ON DELETE SET NULL,
        thread_id      TEXT REFERENCES threads(id) ON DELETE SET NULL,
        message_id     TEXT,
        ranges_json    TEXT NOT NULL,
        updated_at     INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_git_attr_repo_file
        ON git_change_attributions(repo_realpath, file_path);
      CREATE INDEX IF NOT EXISTS idx_git_attr_project_agent
        ON git_change_attributions(project_id, agent_id);
      CREATE INDEX IF NOT EXISTS idx_git_attr_thread
        ON git_change_attributions(thread_id);
      ALTER TABLE messages ADD COLUMN diff_refs_json TEXT;
    `)
    db.prepare('INSERT INTO schema_migrations VALUES (19, ?)').run(Date.now())
  })
}
