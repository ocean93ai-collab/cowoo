import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import { CowooDatabase } from '../db/cowoo-database.js'
import { resolveCowooPaths } from '../paths/cowoo-paths.js'
import { EngineAccountStore } from './engine-account-store.js'
import { CodexSignInManager, type CodexProcessLauncher } from './codex-sign-in-manager.js'

const directories: string[] = []

function createHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'cowoo-codex-login-'))
  directories.push(home)
  return home
}

class FakeChild extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null

  kill(): boolean {
    queueMicrotask(() => {
      this.signalCode = 'SIGTERM'
      this.emit('close', null, 'SIGTERM')
    })
    return true
  }

  finish(code: number): void {
    this.exitCode = code
    this.emit('close', code, null)
  }
}

async function until<T>(read: () => T | null, predicate: (value: T) => boolean): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = read()
    if (value !== null && predicate(value)) return value
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for Codex sign-in test state.')
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

describe('CodexSignInManager', () => {
  it('uses the browser login in a private isolated profile and creates only after status verification', async () => {
    const home = createHome()
    const database = new CowooDatabase(':memory:')
    const accountStore = new EngineAccountStore(database.db)
    const calls: Array<{ args: string[]; options: { cwd?: string; env?: NodeJS.ProcessEnv; stdio?: unknown } }> = []
    const children: FakeChild[] = []
    const spawnProcess: CodexProcessLauncher = (_command, args, options) => {
      calls.push({ args, options })
      const child = new FakeChild()
      children.push(child)
      if (args.includes('status')) {
        void writeFile(join(options.cwd!, 'auth.json'), '{"fixture":true}').then(() => child.finish(0))
      } else {
        queueMicrotask(() => child.finish(0))
      }
      return child as unknown as ChildProcess
    }
    const manager = new CodexSignInManager(
      resolveCowooPaths(home),
      accountStore,
      async () => '/usr/local/bin/codex',
      spawnProcess
    )

    try {
      const started = manager.start({ label: 'Work' })
      expect(started.status).toBe('preparing')
      const completed = await until(() => manager.get(started.id), (state) => state.status === 'completed')
      expect(completed.account).toMatchObject({ engine: 'codex', label: 'Work' })
      expect(accountStore.list('codex')).toEqual([completed.account])
      expect(calls[0]?.args).toEqual(['login', '-c', 'cli_auth_credentials_store=file'])
      expect(calls[1]?.args).toEqual(['login', '-c', 'cli_auth_credentials_store=file', 'status'])
      expect(calls[0]?.options.cwd).toBe(completed.account?.profileDir)
      expect(calls[0]?.options.env?.CODEX_HOME).toBe(completed.account?.profileDir)
      expect(calls[0]?.options.env?.OPENAI_API_KEY).toBeUndefined()
      expect(calls[0]?.options.env?.CODEX_ACCESS_TOKEN).toBeUndefined()
      expect(calls[0]?.options.stdio).toBe('ignore')
      expect(children).toHaveLength(2)
    } finally {
      await manager.close()
      database.close()
    }
  })

  it('prevents concurrent flows and permits a retry after a failed login', async () => {
    const database = new CowooDatabase(':memory:')
    const children: FakeChild[] = []
    let spawnCount = 0
    const spawnProcess: CodexProcessLauncher = (_command, args, options) => {
      spawnCount += 1
      const child = new FakeChild()
      children.push(child)
      if (args.includes('status')) {
        void writeFile(join(options.cwd!, 'auth.json'), '{"fixture":true}').then(() => child.finish(0))
      } else {
        const loginAttempt = children.length
        queueMicrotask(() => child.finish(loginAttempt === 1 ? 1 : 0))
      }
      return child as unknown as ChildProcess
    }
    const manager = new CodexSignInManager(
      resolveCowooPaths(createHome()),
      new EngineAccountStore(database.db),
      async () => '/usr/local/bin/codex',
      spawnProcess
    )
    try {
      const first = manager.start({ label: 'Work' })
      expect(() => manager.start({ label: 'Personal' })).toThrow('already in progress')
      expect((await until(() => manager.get(first.id), (state) => state.status === 'failed')).error)
        .toBe('Codex sign-in did not complete. Start again.')
      const retry = manager.start({ label: 'Personal' })
      const retryState = await until(() => manager.get(retry.id), (state) => state.status === 'completed')
      expect(retryState.account?.label).toBe('Personal')
    } finally {
      await manager.close()
      database.close()
    }
  })

  it('cancels the process and removes the incomplete profile', async () => {
    const home = createHome()
    const database = new CowooDatabase(':memory:')
    let child: FakeChild | undefined
    let spawnCount = 0
    const spawnProcess: CodexProcessLauncher = () => {
      spawnCount += 1
      child = new FakeChild()
      return child as unknown as ChildProcess
    }
    const manager = new CodexSignInManager(
      resolveCowooPaths(home),
      new EngineAccountStore(database.db),
      async () => '/usr/local/bin/codex',
      spawnProcess
    )
    try {
      const started = manager.start({ label: 'Work' })
      await until(() => manager.get(started.id), (state) => state.status === 'waiting_for_browser')
      const cancelled = await manager.cancel(started.id)
      expect(cancelled?.status).toBe('cancelled')
      expect(child?.signalCode).toBe('SIGTERM')
      expect(spawnCount).toBe(1)
    } finally {
      await manager.close()
      database.close()
    }
  })
})
