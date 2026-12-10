import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { chmod, lstat, mkdir, realpath, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { resolveCliExecutable } from '@cowoo/agent-engine'
import {
  CodexSignInStateSchema,
  type CodexSignInState,
  type StartCodexSignInInput
} from '@cowoo/shared'
import type { EngineAccountStore } from './engine-account-store.js'
import type { CowooPaths } from '../paths/cowoo-paths.js'

const SIGN_IN_TIMEOUT_MS = 10 * 60_000
const STATUS_TIMEOUT_MS = 10_000
const CHILD_STOP_TIMEOUT_MS = 2_000
const STATE_RETENTION_MS = 15 * 60_000
const PRIVATE_PROFILE_RELATIVE_PATH = join('engine-accounts', 'codex')
const AUTH_ENVIRONMENT_KEYS = [
  'OPENAI_API_KEY',
  'CODEX_ACCESS_TOKEN',
  'CODEX_API_KEY',
  'OPENAI_BASE_URL'
]
const FILE_CREDENTIAL_STORE_CONFIG = 'cli_auth_credentials_store=file'

interface SignInJob {
  state: CodexSignInState
  profileDir: string
  child?: ChildProcess
  timeout?: ReturnType<typeof setTimeout>
  retention?: ReturnType<typeof setTimeout>
  cleanup?: Promise<void>
}

export type CodexProcessLauncher = (
  command: string,
  args: string[],
  options: SpawnOptions
) => ChildProcess

function safeEnvironment(profileDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: profileDir }
  for (const key of AUTH_ENVIRONMENT_KEYS) delete env[key]
  return env
}

function isTerminal(status: CodexSignInState['status']): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

function waitForClose(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()
  return new Promise((resolveWait) => {
    const timer = setTimeout(() => {
      child.off('close', onClose)
      resolveWait()
    }, timeoutMs)
    const onClose = () => {
      clearTimeout(timer)
      resolveWait()
    }
    child.once('close', onClose)
  })
}

export class CodexSignInManager {
  private readonly jobs = new Map<string, SignInJob>()
  private activeJobId: string | null = null
  private readonly profileRoot: string
  private readonly accountRoot: string

  constructor(
    paths: CowooPaths,
    private readonly accountStore: EngineAccountStore,
    private readonly resolveExecutable: () => Promise<string | null> = () =>
      resolveCliExecutable('codex'),
    private readonly spawnProcess: CodexProcessLauncher = spawn,
    private readonly now: () => number = Date.now
  ) {
    this.profileRoot = resolve(paths.rootDir, PRIVATE_PROFILE_RELATIVE_PATH)
    this.accountRoot = dirname(this.profileRoot)
  }

  start(input: StartCodexSignInInput): CodexSignInState {
    if (this.activeJobId) {
      const active = this.jobs.get(this.activeJobId)
      if (active && !isTerminal(active.state.status)) {
        throw new Error('A Codex sign-in is already in progress.')
      }
      this.activeJobId = null
    }
    const id = randomUUID()
    const createdAt = this.now()
    const profileDir = join(this.profileRoot, id)
    const job: SignInJob = {
      profileDir,
      state: CodexSignInStateSchema.parse({
        id,
        status: 'preparing',
        createdAt,
        expiresAt: createdAt + SIGN_IN_TIMEOUT_MS
      })
    }
    this.jobs.set(id, job)
    this.activeJobId = id
    job.timeout = setTimeout(
      () => void this.fail(job, 'Codex sign-in timed out. Start again.'),
      SIGN_IN_TIMEOUT_MS
    )
    job.timeout.unref?.()
    void this.run(job, input)
    return this.snapshot(job)
  }

  get(id: string): CodexSignInState | null {
    const job = this.jobs.get(id)
    return job ? this.snapshot(job) : null
  }

  async cancel(id: string): Promise<CodexSignInState | null> {
    const job = this.jobs.get(id)
    if (!job) return null
    if (isTerminal(job.state.status)) return this.snapshot(job)
    job.state = CodexSignInStateSchema.parse({ ...job.state, status: 'cancelled' })
    this.finishActive(job)
    await this.stopChild(job.child)
    await this.removePartialProfile(job)
    this.retainState(job)
    return this.snapshot(job)
  }

  async close(): Promise<void> {
    if (this.activeJobId) await this.cancel(this.activeJobId)
    for (const job of this.jobs.values()) {
      if (job.retention) clearTimeout(job.retention)
    }
  }

  private async run(job: SignInJob, input: StartCodexSignInInput): Promise<void> {
    try {
      const executable = await this.resolveExecutable()
      if (job.state.status !== 'preparing') return
      if (!executable) throw new Error('Codex CLI was not found.')
      await mkdir(this.accountRoot, { recursive: true, mode: 0o700 })
      const accountRootStat = await lstat(this.accountRoot)
      if (!accountRootStat.isDirectory() || accountRootStat.isSymbolicLink()) {
        throw new Error('The Cowoo account profile directory is not safe.')
      }
      await chmod(this.accountRoot, 0o700)
      await mkdir(this.profileRoot, { recursive: true, mode: 0o700 })
      const profileRootStat = await lstat(this.profileRoot)
      if (!profileRootStat.isDirectory() || profileRootStat.isSymbolicLink()) {
        throw new Error('The Codex profile directory is not safe.')
      }
      await chmod(this.profileRoot, 0o700)
      await mkdir(job.profileDir, { mode: 0o700 })
      if (job.state.status !== 'preparing') {
        await this.removePartialProfile(job)
        return
      }

      const env = safeEnvironment(job.profileDir)
      const child = this.spawnProcess(executable, ['login', '-c', FILE_CREDENTIAL_STORE_CONFIG], {
        cwd: job.profileDir,
        env,
        stdio: 'ignore',
        windowsHide: true
      })
      job.child = child
      job.state = CodexSignInStateSchema.parse({ ...job.state, status: 'waiting_for_browser' })
      child.once(
        'error',
        () =>
          void this.fail(
            job,
            'Codex sign-in could not start. Check the local Codex CLI and try again.'
          )
      )
      child.once('close', (code) => void this.onLoginClosed(job, executable, input, code))
    } catch {
      await this.fail(
        job,
        'Codex sign-in could not start. Check the local Codex CLI and try again.'
      )
    }
  }

  private async onLoginClosed(
    job: SignInJob,
    executable: string,
    input: StartCodexSignInInput,
    code: number | null
  ): Promise<void> {
    job.child = undefined
    if (job.state.status !== 'waiting_for_browser') {
      if (!isTerminal(job.state.status))
        await this.fail(job, 'Codex sign-in was interrupted. Start again.')
      return
    }
    if (code !== 0) {
      await this.fail(job, 'Codex sign-in did not complete. Start again.')
      return
    }
    job.state = CodexSignInStateSchema.parse({ ...job.state, status: 'verifying' })
    const verified = await this.verifyLogin(job, executable)
    if (job.state.status !== 'verifying') return
    if (!verified || !(await this.hasPrivateAuthFile(job.profileDir))) {
      await this.fail(job, 'Codex did not confirm a signed-in ChatGPT account. Start again.')
      return
    }
    try {
      const nextPriority =
        Math.max(-1, ...this.accountStore.list('codex').map((account) => account.priority)) + 1
      const account = this.accountStore.create({
        engine: 'codex',
        label: input.label,
        profileDir: job.profileDir,
        enabled: true,
        priority: nextPriority
      })
      job.state = CodexSignInStateSchema.parse({ ...job.state, status: 'completed', account })
      this.finishActive(job)
      this.retainState(job)
    } catch {
      await this.fail(job, 'Codex sign-in was verified but the account could not be saved.')
    }
  }

  private async hasPrivateAuthFile(profileDir: string): Promise<boolean> {
    try {
      const authFile = await lstat(join(profileDir, 'auth.json'))
      return authFile.isFile() && !authFile.isSymbolicLink() && authFile.size > 0
    } catch {
      return false
    }
  }

  private verifyLogin(job: SignInJob, executable: string): Promise<boolean> {
    return new Promise((resolveVerification) => {
      let settled = false
      const settle = (value: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveVerification(value)
      }
      let child: ChildProcess
      try {
        child = this.spawnProcess(
          executable,
          ['login', '-c', FILE_CREDENTIAL_STORE_CONFIG, 'status'],
          {
            cwd: job.profileDir,
            env: safeEnvironment(job.profileDir),
            stdio: 'ignore',
            windowsHide: true
          }
        )
      } catch {
        resolveVerification(false)
        return
      }
      job.child = child
      const timer = setTimeout(() => {
        child.kill('SIGTERM')
        settle(false)
      }, STATUS_TIMEOUT_MS)
      timer.unref?.()
      child.once('error', () => {
        if (job.child === child) job.child = undefined
        settle(false)
      })
      child.once('close', (code) => {
        if (job.child === child) job.child = undefined
        settle(code === 0)
      })
    })
  }

  private async fail(job: SignInJob, error: string): Promise<void> {
    if (isTerminal(job.state.status)) return
    job.state = CodexSignInStateSchema.parse({ ...job.state, status: 'failed', error })
    this.finishActive(job)
    await this.stopChild(job.child)
    await this.removePartialProfile(job)
    this.retainState(job)
  }

  private async stopChild(child: ChildProcess | undefined): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return
    child.kill('SIGTERM')
    await waitForClose(child, CHILD_STOP_TIMEOUT_MS)
  }

  private async removePartialProfile(job: SignInJob): Promise<void> {
    if (job.cleanup) return job.cleanup
    job.cleanup = (async () => {
      try {
        if (dirname(job.profileDir) !== this.profileRoot) return
        const [accountRootStat, profileRootStat] = await Promise.all([
          lstat(this.accountRoot),
          lstat(this.profileRoot)
        ])
        if (
          !accountRootStat.isDirectory() ||
          accountRootStat.isSymbolicLink() ||
          !profileRootStat.isDirectory() ||
          profileRootStat.isSymbolicLink()
        )
          return
        const stat = await lstat(job.profileDir)
        if (!stat.isDirectory() || stat.isSymbolicLink()) return
        const [resolvedRoot, resolvedProfile] = await Promise.all([
          realpath(this.profileRoot),
          realpath(job.profileDir)
        ])
        if (dirname(resolvedProfile) === resolvedRoot) {
          await rm(job.profileDir, { recursive: true, force: true })
        }
      } catch {
        // Cleanup is best-effort; the generated path is isolated under the Cowoo profile root.
      }
    })()
    return job.cleanup
  }

  private finishActive(job: SignInJob): void {
    if (job.timeout) clearTimeout(job.timeout)
    job.timeout = undefined
    if (this.activeJobId === job.state.id) this.activeJobId = null
  }

  private retainState(job: SignInJob): void {
    if (job.retention) clearTimeout(job.retention)
    job.retention = setTimeout(() => this.jobs.delete(job.state.id), STATE_RETENTION_MS)
    job.retention.unref?.()
  }

  private snapshot(job: SignInJob): CodexSignInState {
    return CodexSignInStateSchema.parse(job.state)
  }
}
