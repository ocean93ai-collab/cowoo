import type { DatabaseSync } from 'node:sqlite'
import { withTransaction } from './row-mappers.js'

export function migrateLocalThreadWorkspace(db: DatabaseSync): void {
  withTransaction(db, () => {
    if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = 23').get()) return
    if (
      !db
        .prepare(
          "SELECT 1 FROM pragma_table_info('threads') WHERE name = 'local_workspace_subpath'"
        )
        .get()
    ) {
      db.exec('ALTER TABLE threads ADD COLUMN local_workspace_subpath TEXT')
    }
    db.prepare('INSERT INTO schema_migrations VALUES (23, ?)').run(Date.now())
  })
}
