import { describe, expect, it } from 'vitest'
import { computeBlockingTree } from '../blockingTree'
import type { ActivitySession } from '../../types/dba'

function makeSession(overrides: Partial<ActivitySession>): ActivitySession {
  return {
    pid: '100',
    user: 'postgres',
    database: 'app',
    state: 'active',
    durationMs: 1000,
    query: 'SELECT 1',
    ...overrides,
  }
}

describe('computeBlockingTree', () => {
  it('identifies root blockers and computes cascade depth', () => {
    const sessions: ActivitySession[] = [
      makeSession({ pid: '10', durationMs: 25000, state: 'idle in transaction' }),
      makeSession({ pid: '20', blockedBy: '10', durationMs: 15000 }),
      makeSession({ pid: '30', blockedBy: '20', durationMs: 5000 }),
      makeSession({ pid: '40', durationMs: 200 }),
    ]

    const result = computeBlockingTree(sessions)

    expect(result.blockedCount).toBe(2)
    expect(Array.from(result.rootBlockerPids)).toEqual(['10'])

    const node10 = result.nodes.find((n) => n.session.pid === '10')
    const node20 = result.nodes.find((n) => n.session.pid === '20')
    const node30 = result.nodes.find((n) => n.session.pid === '30')

    expect(node10?.isRootBlocker).toBe(true)
    expect(node10?.blockedPids).toEqual(['20'])
    expect(node10?.depth).toBe(0)

    expect(node20?.isRootBlocker).toBe(false)
    expect(node20?.depth).toBe(1)

    expect(node30?.depth).toBe(2)
    // Root blocker should be sorted first
    expect(result.nodes[0].session.pid).toBe('10')
  })
})
