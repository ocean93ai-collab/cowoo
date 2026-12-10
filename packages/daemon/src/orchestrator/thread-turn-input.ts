import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { buildCowooMcpStdioSpecs } from '../mcp/cowoo-mcp-launcher.js'
import {
  defaultAgentPermission,
  engineDisplayName,
  type Agent,
  type DiffQuoteReference,
  type Project,
  type SendMessageInput,
  type Thread,
  type TurnReasoning,
  type Message
} from '@cowoo/shared'
import { openingRequestForTitle } from '../db/thread-title.js'
import {
  resolveTurnModel,
  validateTurnReasoning,
  splitCliArgs,
  type AgentTurnImageAttachment,
  type AgentTurnInput
} from '@cowoo/agent-engine'
import { threadAttachmentsDir, threadNotesDir } from '../paths/cowoo-paths.js'
import { fileWorkspace } from '../workspace/thread-workspace.js'
import {
  ensureLocalThreadWorkspace,
  readInheritedProjectInstructions
} from '../workspace/thread-local-workspace.js'
import { ensureProjectWorkspace } from '../workspace/workspace-provisioner.js'
import { appendTurnSystemNotes, buildAgentSystemContext } from '../prompts/agent-system-context.js'
import type { ResolvedFileAttachment } from '../workspace/thread-attachments.js'
import { loadAgentSessionHandle } from './thread-message-store.js'
import { resolveAssignedEngineAccount } from './engine-account-resolver.js'
import { buildAttachmentPromptContext, composeTurnPromptParts } from './thread-attachment-prompt.js'
import type { ThreadTurnRunnerDeps } from './thread-turn-runner.js'
export interface ThreadTurnRequest {
  readonly project: Project
  readonly thread: Thread
  readonly teammates: readonly Agent[]
  readonly agent: Agent
  readonly forkSession?: boolean
  readonly prompt: string
  readonly appendThreadTitlePrompt?: boolean
  readonly otherMentionedAgents?: readonly string[]
  readonly images?: readonly AgentTurnImageAttachment[]
  readonly fileAttachments?: readonly ResolvedFileAttachment[]
  readonly diffReferences?: readonly DiffQuoteReference[]
  readonly reasoning?: TurnReasoning
  readonly agentMessage: Message
}
export function currentAgentPermission(
  deps: Pick<ThreadTurnRunnerDeps, 'engineSettingsStore'>,
  agent: Agent
) {
  return (
    agent.permissionMode ??
    defaultAgentPermission(
      agent.engine,
      deps.engineSettingsStore?.get(agent.engine).autoApprove ?? true
    )
  )
}
export function currentAgentTurnModel(
  deps: Pick<ThreadTurnRunnerDeps, 'engineSettingsStore'>,
  agent: Agent,
  reasoning?: TurnReasoning
) {
  const settings = deps.engineSettingsStore?.get(agent.engine)
  return resolveTurnModel(
    agent.engine,
    agent.model ?? settings?.defaultModel ?? null,
    reasoning,
    agent.reasoning,
    settings?.defaultReasoning
  )
}

export function resolveMessageReasoning(
  deps: ThreadTurnRunnerDeps,
  recipients: readonly Agent[],
  input: SendMessageInput
): ReadonlyMap<string, TurnReasoning> {
  const reasoningByAgent = new Map<string, TurnReasoning>(
    Object.entries(input.reasoningByAgentId ?? {})
  )
  const onlyRecipient = recipients.length === 1 ? recipients[0] : undefined
  if (onlyRecipient && input.reasoning && !reasoningByAgent.has(onlyRecipient.id)) {
    reasoningByAgent.set(onlyRecipient.id, input.reasoning)
  }
  for (const [id, preference] of reasoningByAgent) {
    const agent = recipients.find((recipient) => recipient.id === id)
    if (!agent) throw new Error('Reasoning preferences must target a message recipient.')
    validateTurnReasoning(
      agent.engine,
      agent.model ?? deps.engineSettingsStore?.get(agent.engine).defaultModel ?? null,
      preference
    )
  }
  return reasoningByAgent
}

export async function enrichTurnInputWithSessionContext(
  deps: ThreadTurnRunnerDeps,
  threadId: string,
  rawPrompt: string,
  input: AgentTurnInput
): Promise<AgentTurnInput> {
  if (!deps.sessionContextService) return input
  const ctx = await deps.sessionContextService.buildPromptContextForMessage(threadId, rawPrompt)
  return ctx ? { ...input, prompt: `${input.prompt}\n\n${ctx}` } : input
}
export function formatDiffReferencesPromptContext(
  refs: readonly DiffQuoteReference[] | undefined
): string {
  if (!refs || refs.length === 0) return ''
  const blocks = refs.map((ref) => {
    const scope = ref.scope ?? 'line'
    const authorNote = ref.authorAgentName ? ` | last edited by @${ref.authorAgentName}` : ''
    if (scope === 'line') {
      const lineRange =
        ref.startLine === ref.endLine ? `L${ref.startLine}` : `L${ref.startLine}-L${ref.endLine}`
      const sideNote = ref.side === 'old' ? ' (old/HEAD side)' : ''
      return [
        `[${ref.repoName}/${ref.path} ${lineRange}${sideNote} | ${ref.section}${authorNote}]`,
        '```diff',
        ref.snippet.trimEnd(),
        '```'
      ].join('\n')
    }
    if (scope === 'file') {
      const stats = `+${ref.additions} -${ref.deletions}`
      const header = `[${ref.repoName}/${ref.path} (whole file) | ${stats} | ${ref.section}${authorNote}]`
      const body = ref.snippet.trimEnd()
      return body
        ? [header, '```diff', body, '```'].join('\n')
        : `${header}\n(Inspect the file diff in workspace directly if needed.)`
    }
    const label = ref.label ?? ref.repoName
    const count = ref.fileCount ?? ref.filePaths?.length ?? 1
    const stats = `+${ref.additions} -${ref.deletions}`
    const header = `[${scope}: ${label} (${count} changed files) | ${stats}${authorNote}]`
    const fileList = ref.filePaths?.length
      ? ref.filePaths.map((filePath) => `- ${filePath}`).join('\n')
      : ref.snippet.trimEnd()
    return [header, fileList, '(Inspect specific files or run git diff for full context.)']
      .filter(Boolean)
      .join('\n')
  })
  return `Referenced Git Diff Context:\n\n${blocks.join('\n\n')}`
}

function summarizePreviousMessages(
  db: ThreadTurnRunnerDeps['db'],
  threadId: string,
  currentMessageId: string
): string {
  const rows = db
    .prepare(
      `SELECT sender_type, content FROM messages
       WHERE thread_id = ? AND id != ? AND trim(content) != '' ORDER BY created_at DESC LIMIT 8`
    )
    .all(threadId, currentMessageId) as Array<{ sender_type: string; content: string }>
  return (
    rows
      .toReversed()
      .map(
        (row) => `${row.sender_type === 'user' ? 'User' : 'Agent'}: ${row.content.slice(0, 1200)}`
      )
      .join('\n') || 'No prior messages were available.'
  )
}

export async function buildThreadTurnInput(
  deps: ThreadTurnRunnerDeps,
  params: ThreadTurnRequest,
  signal: AbortSignal
): Promise<AgentTurnInput> {
  const { project, thread, teammates, agent } = params
  const { root: cwd, mounts } = fileWorkspace(deps.paths, project, thread)
  let inheritedInstructions
  if (thread.workspaceMode === 'worktree') {
    await mkdir(cwd, { recursive: true })
  } else if (thread.localWorkspaceSubpath && project.repos[0] && mounts[0]) {
    ensureLocalThreadWorkspace(deps.paths, thread.id, mounts[0].path, mounts[0].name)
    inheritedInstructions = readInheritedProjectInstructions(
      project.repos[0].path,
      thread.localWorkspaceSubpath
    )
  } else {
    ensureProjectWorkspace(deps.paths, project.id, project.repos)
  }

  const openingRequest = openingRequestForTitle(deps.db, thread.id, agent.id)
  const diffContext = formatDiffReferencesPromptContext(params.diffReferences)
  const fileAttachments = params.fileAttachments ?? []
  const attachmentContext = await buildAttachmentPromptContext(fileAttachments)
  const rawPrompt = composeTurnPromptParts({
    diffContext,
    attachmentContext,
    prompt: params.prompt,
    hasFileAttachments: fileAttachments.length > 0
  })
  const prompt = appendTurnSystemNotes(rawPrompt, {
    agentName: agent.name,
    includeThreadTitle: Boolean(params.appendThreadTitlePrompt && openingRequest),
    otherMentionedAgents: params.otherMentionedAgents
  })
  const attachmentDir = threadAttachmentsDir(deps.paths, thread.id)
  const readonlyAttachmentDir =
    fileAttachments.length > 0 || (params.images?.length ?? 0) > 0 || existsSync(attachmentDir)
      ? attachmentDir
      : undefined

  const systemContext = await buildAgentSystemContext(
    deps.memoryStore,
    project,
    agent,
    teammates,
    { cwd, mounts, mode: thread.workspaceMode, inheritedInstructions },
    Boolean(thread.directAgentId)
  )
  const assignment = deps.engineAccountStore?.getAssignment(agent.id) ?? {
    mode: 'default' as const
  }
  if (assignment.mode !== 'default' && agent.engine !== 'claude' && agent.engine !== 'codex') {
    throw new Error('Multiple CLI profiles are currently supported for Claude Code and Codex.')
  }
  const account = deps.engineAccountStore
    ? resolveAssignedEngineAccount(deps.engineAccountStore, agent.id, agent.engine)
    : null
  const accountId = account?.id ?? null
  const previous = deps.db
    .prepare('SELECT account_id FROM thread_agent_sessions WHERE thread_id = ? AND agent_id = ?')
    .get(thread.id, agent.id) as { account_id: string | null } | undefined
  const switchedAccount = Boolean(previous && previous.account_id !== accountId)
  const resumeHandle = loadAgentSessionHandle(deps.db, thread.id, agent, accountId)
  const engineCli = deps.engineSettingsStore?.get(agent.engine)
  const accountEnv =
    account && agent.engine === 'claude'
      ? { CLAUDE_CONFIG_DIR: account.profileDir }
      : account && agent.engine === 'codex'
        ? { CODEX_HOME: account.profileDir }
        : undefined
  const mergedEnv = { ...engineCli?.env, ...accountEnv }
  const extraEnv = Object.keys(mergedEnv).length > 0 ? mergedEnv : undefined
  const extraArgs = engineCli?.extraArgs ? splitCliArgs(engineCli.extraArgs) : undefined

  if (engineCli && !engineCli.enabled) {
    throw new Error(
      `Engine "${engineDisplayName(agent.engine)}" is disabled in Settings > Agent Engines.`
    )
  }

  const caller = {
    projectId: project.id,
    threadId: thread.id,
    agentId: agent.id,
    sourceMessageId: params.agentMessage.id
  }
  const browserMcpEnabled = deps.browserStore?.getSettings().agentMcpEnabled ?? true
  let bearerToken = deps.daemonToken
  if (agent.engine === 'pi') {
    if (!deps.turnMcpCredentials) throw new Error('Pi requires scoped Cowoo MCP credentials.')
    bearerToken = deps.turnMcpCredentials.issue(caller, browserMcpEnabled, signal)
  }

  return {
    turnKey: `${thread.id}:${agent.id}:${params.agentMessage.id}`,
    engine: agent.engine,
    accountId,
    cwd,
    workspaceMountPaths: mounts.map((mount) => mount.path),
    prompt: switchedAccount
      ? `${prompt}\n\nPrevious session context summary:\n${summarizePreviousMessages(
          deps.db,
          thread.id,
          params.agentMessage.id
        )}`
      : prompt,
    ...(params.images?.length ? { images: params.images } : {}),
    ...(readonlyAttachmentDir ? { readonlyAttachmentDir } : {}),
    systemContext,
    resumeHandle,
    ...(agent.engine === 'pi' && {
      nativeSessionDirectory: join(threadNotesDir(deps.paths, thread.id), 'pi-sessions', agent.id)
    }),
    forkSession: params.forkSession,
    ...currentAgentTurnModel(deps, agent, params.reasoning),
    executableOverride: engineCli?.executableOverride,
    extraArgs,
    env: extraEnv,
    permissionMode: currentAgentPermission(deps, agent),
    mcpServers: buildCowooMcpStdioSpecs({
      url: deps.getDaemonUrl(),
      bearerToken,
      ...caller,
      browserMcpEnabled
    }),
    signal
  }
}
