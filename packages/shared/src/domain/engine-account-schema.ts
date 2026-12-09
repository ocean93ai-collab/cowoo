import { z } from 'zod'
import { EngineKindSchema } from './agent-schema.js'

export const EngineAccountSchema = z.object({
  id: z.string().uuid(),
  engine: EngineKindSchema,
  label: z.string().trim().min(1).max(80),
  profileDir: z.string().trim().min(1),
  enabled: z.boolean().default(true),
  priority: z.number().int().nonnegative().default(0),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative()
})
export type EngineAccount = z.infer<typeof EngineAccountSchema>

export const CreateEngineAccountInputSchema = EngineAccountSchema.pick({
  engine: true,
  label: true,
  profileDir: true,
  enabled: true,
  priority: true
})
export type CreateEngineAccountInput = z.infer<typeof CreateEngineAccountInputSchema>

export const UpdateEngineAccountInputSchema = CreateEngineAccountInputSchema.omit({ engine: true }).partial()
export type UpdateEngineAccountInput = z.infer<typeof UpdateEngineAccountInputSchema>

export const EngineAccountQuotaSchema = z.object({
  accountId: z.string().uuid(),
  status: z.enum(['unknown', 'available', 'rate_limited', 'exhausted']),
  checkedAt: z.number().int().nonnegative().nullable(),
  cooldownUntil: z.number().int().nonnegative().nullable()
})
export type EngineAccountQuota = z.infer<typeof EngineAccountQuotaSchema>

export const AgentAccountAssignmentSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('default') }),
  z.object({ mode: z.literal('fixed'), accountId: z.string().uuid() }),
  z.object({ mode: z.literal('rotate') })
])
export type AgentAccountAssignment = z.infer<typeof AgentAccountAssignmentSchema>

export const UpdateAgentAccountAssignmentInputSchema = AgentAccountAssignmentSchema

export const StartCodexSignInInputSchema = z.object({
  label: z.string().trim().min(1).max(80)
})
export type StartCodexSignInInput = z.infer<typeof StartCodexSignInInputSchema>

export const CodexSignInStatusSchema = z.enum([
  'preparing',
  'waiting_for_browser',
  'verifying',
  'completed',
  'failed',
  'cancelled'
])
export const CodexSignInStateSchema = z.object({
  id: z.string().uuid(),
  status: CodexSignInStatusSchema,
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  error: z.string().optional(),
  account: EngineAccountSchema.optional()
})
export type CodexSignInState = z.infer<typeof CodexSignInStateSchema>
export const CodexSignInStartResponseSchema = z.object({
  flowId: z.string().uuid(),
  state: CodexSignInStateSchema
})
export const CodexSignInStateResponseSchema = z.object({ state: CodexSignInStateSchema })
