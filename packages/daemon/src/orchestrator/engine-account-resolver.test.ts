import { describe, expect, it } from 'vitest'
import type { EngineAccount } from '@cowoo/shared'
import { selectEngineAccount } from './engine-account-resolver.js'

const account = (id: string, priority: number, enabled = true): EngineAccount => ({
  id, engine: 'claude', label: id, profileDir: `/profiles/${id}`, enabled, priority,
  createdAt: 1, updatedAt: 1
})

describe('selectEngineAccount', () => {
  it('returns no account for default assignment and the exact account for fixed assignment', () => {
    const accounts = [account('first', 0)]
    expect(selectEngineAccount({ mode: 'default' }, accounts, new Map())).toBeNull()
    expect(selectEngineAccount({ mode: 'fixed', accountId: 'first' }, accounts, new Map())?.id).toBe('first')
  })

  it('rotates by priority past limited accounts and expired cooldowns', () => {
    const accounts = [account('limited', 0), account('cooling', 1), account('next', 2)]
    const quota = new Map([
      ['limited', { status: 'rate_limited', cooldownUntil: null }],
      ['cooling', { status: 'available', cooldownUntil: 200 }]
    ])
    expect(selectEngineAccount({ mode: 'rotate' }, accounts, quota, 100)?.id).toBe('next')
  })

  it('fails clearly when rotation has no available account', () => {
    expect(() => selectEngineAccount({ mode: 'rotate' }, [], new Map())).toThrow('No enabled engine account is available')
  })

  it('allows a rate-limited account again after its recorded cooldown', () => {
    const quota = new Map([['first', { status: 'rate_limited', cooldownUntil: 90 }]])
    expect(selectEngineAccount({ mode: 'rotate' }, [account('first', 0)], quota, 100)?.id).toBe('first')
  })
})
