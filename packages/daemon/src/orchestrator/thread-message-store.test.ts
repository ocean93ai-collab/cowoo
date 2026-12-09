import { DatabaseSync } from 'node:sqlite'
import { ThreadMessageCursorSchema } from '@cowoo/shared'
import type { Agent } from '@cowoo/shared'
import { expect, it } from 'vitest'
import {
  createUserMessage,
  insertMessageRow,
  loadAgentSessionHandle,
  listThreadMessagePage,
  listThreadMessagesFromDb,
  saveAgentSessionHandle
} from './thread-message-store.js'
import { CowooDatabase } from '../db/cowoo-database.js'
import { EngineAccountStore } from '../settings/engine-account-store.js'

it('paginates messages without skipping rows with the same timestamp', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, thread_id TEXT, sender_type TEXT, sender_agent_id TEXT,
        target_agent_id TEXT, recipient_agent_ids_json TEXT, content TEXT,
        attachments_json TEXT, diff_refs_json TEXT,
        steps_json TEXT, status TEXT, usage_json TEXT, created_at INTEGER, completed_at INTEGER
      );
      CREATE INDEX idx_messages_thread_time ON messages (thread_id, created_at);
    `)
    const messages = Array.from({ length: 205 }, (_, i) =>
      createUserMessage('thread', 'agent', `Message ${i}`, 123)
    )
    for (const message of messages) insertMessageRow(db, message)
    insertMessageRow(db, createUserMessage('other-thread', 'agent', 'Other thread', 123))

    const first = listThreadMessagePage(db, 'thread')
    const second = listThreadMessagePage(
      db,
      'thread',
      ThreadMessageCursorSchema.parse(first.nextCursor)
    )
    const last = listThreadMessagePage(
      db,
      'thread',
      ThreadMessageCursorSchema.parse(second.nextCursor)
    )

    expect([first.messages.length, second.messages.length, last.messages.length]).toEqual([
      100, 100, 5
    ])
    expect(
      [...first.messages, ...second.messages, ...last.messages].map((message) => message.id)
    ).toEqual(messages.map((message) => message.id))
    expect(last.nextCursor).toBeNull()
  } finally {
    db.close()
  }
})

it('persists and reads back the explicit recipient list', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`
      CREATE TABLE messages (
        id TEXT PRIMARY KEY, thread_id TEXT, sender_type TEXT, sender_agent_id TEXT,
        target_agent_id TEXT, recipient_agent_ids_json TEXT, content TEXT,
        attachments_json TEXT, diff_refs_json TEXT,
        steps_json TEXT, status TEXT, usage_json TEXT, created_at INTEGER, completed_at INTEGER
      );
    `)
    insertMessageRow(
      db,
      createUserMessage('thread', 'agent-a', 'hi', 100, [], [], ['agent-a', 'agent-b'])
    )
    const [stored] = listThreadMessagesFromDb(db, 'thread')
    expect(stored?.recipientAgentIds).toEqual(['agent-a', 'agent-b'])
  } finally {
    db.close()
  }
})

it('does not resume a native session after its account changes', () => {
  const database = new CowooDatabase(':memory:')
  try {
    const now = Date.now()
    database.db
      .prepare("INSERT INTO projects (id, name, repos_json, created_at, updated_at) VALUES ('p', 'P', '[]', ?, ?)")
      .run(now, now)
    database.db
      .prepare("INSERT INTO agents (id, scope, project_id, name, engine, transport, created_at, updated_at) VALUES ('a', 'project', 'p', 'A', 'claude', 'claude-sdk', ?, ?)")
      .run(now, now)
    database.db
      .prepare("INSERT INTO threads (id, project_id, title, created_at, updated_at) VALUES ('t', 'p', 'T', ?, ?)")
      .run(now, now)
    const store = new EngineAccountStore(database.db)
    const oldAccount = store.create({ engine: 'claude', label: 'Old', profileDir: '/old', enabled: true, priority: 0 })
    const newAccount = store.create({ engine: 'claude', label: 'New', profileDir: '/new', enabled: true, priority: 1 })
    const agent = { id: 'a', engine: 'claude', transport: 'claude-sdk' } as Agent
    saveAgentSessionHandle(database.db, 't', agent, 'native-old', oldAccount.id)
    expect(loadAgentSessionHandle(database.db, 't', agent, newAccount.id)).toBeUndefined()
    expect(loadAgentSessionHandle(database.db, 't', agent, oldAccount.id)?.nativeSessionId).toBe('native-old')
  } finally {
    database.close()
  }
})
