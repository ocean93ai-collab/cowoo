import {
  AgentAccountAssignmentSchema,
  CreateEngineAccountInputSchema,
  UpdateEngineAccountInputSchema
} from '@cowoo/shared'
import type { Hono } from 'hono'
import type { EngineAccountStore } from '../settings/engine-account-store.js'
import { readJsonBody } from './daemon-route-helpers.js'

export function registerEngineAccountRoutes(app: Hono, store: EngineAccountStore): void {
  app.get('/api/engine-accounts', (c) => c.json({ accounts: store.list(), quota: store.listQuota() }))
  app.post('/api/engine-accounts', async (c) => {
    const body = await readJsonBody(c)
    if (!body.ok) return body.response
    const input = CreateEngineAccountInputSchema.safeParse(body.data)
    if (!input.success) return c.json({ error: input.error.flatten() }, 400)
    return c.json({ account: store.create(input.data) }, 201)
  })
  app.patch('/api/engine-accounts/:accountId', async (c) => {
    const body = await readJsonBody(c)
    if (!body.ok) return body.response
    const input = UpdateEngineAccountInputSchema.safeParse(body.data)
    if (!input.success) return c.json({ error: input.error.flatten() }, 400)
    const account = store.update(c.req.param('accountId'), input.data)
    return account ? c.json({ account }) : c.json({ error: 'Engine account not found' }, 404)
  })
  app.delete('/api/engine-accounts/:accountId', (c) =>
    store.delete(c.req.param('accountId')) ? c.body(null, 204) : c.json({ error: 'Engine account not found' }, 404)
  )
  app.get('/api/agents/:agentId/account-assignment', (c) => {
    const assignment = store.getAssignment(c.req.param('agentId'))
    return c.json({ assignment })
  })
  app.put('/api/agents/:agentId/account-assignment', async (c) => {
    const body = await readJsonBody(c)
    if (!body.ok) return body.response
    const input = AgentAccountAssignmentSchema.safeParse(body.data)
    if (!input.success) return c.json({ error: input.error.flatten() }, 400)
    try {
      store.setAssignment(c.req.param('agentId'), input.data)
      return c.json({ assignment: store.getAssignment(c.req.param('agentId')) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return c.json({ error: message }, message === 'Agent not found' ? 404 : 400)
    }
  })
}
