import type { ActivitySession, BlockingNode } from '../types/dba'

/**
 * Parses comma-separated blocker PIDs into normalized trimmed IDs.
 */
export function parseBlockerPids(blockedBy?: string): string[] {
  if (!blockedBy) return []
  return blockedBy
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
}

/**
 * Computes blocking relationships and identifies root blockers (sessions blocking others
 * while not blocked themselves).
 */
export function computeBlockingTree(sessions: ActivitySession[]): {
  nodes: BlockingNode[]
  rootBlockerPids: Set<string>
  blockedCount: number
} {
  const byPid = new Map<string, ActivitySession>()
  const childrenByPid = new Map<string, string[]>()

  for (const s of sessions) {
    byPid.set(s.pid, s)
  }

  let blockedCount = 0
  for (const s of sessions) {
    const blockers = parseBlockerPids(s.blockedBy)
    if (blockers.length > 0) blockedCount++
    for (const blockerPid of blockers) {
      const list = childrenByPid.get(blockerPid) ?? []
      list.push(s.pid)
      childrenByPid.set(blockerPid, list)
    }
  }

  const rootBlockerPids = new Set<string>()
  for (const s of sessions) {
    const isBlockingSomeone = (childrenByPid.get(s.pid)?.length ?? 0) > 0
    const isBlocked = parseBlockerPids(s.blockedBy).length > 0
    if (isBlockingSomeone && !isBlocked) {
      rootBlockerPids.add(s.pid)
    }
  }

  const depthCache = new Map<string, number>()
  function getDepth(pid: string, visited = new Set<string>()): number {
    if (depthCache.has(pid)) return depthCache.get(pid)!
    if (visited.has(pid)) return 0
    visited.add(pid)
    const session = byPid.get(pid)
    const blockers = parseBlockerPids(session?.blockedBy)
    if (blockers.length === 0) {
      depthCache.set(pid, 0)
      return 0
    }
    const maxParentDepth = Math.max(
      ...blockers.map((b) => (byPid.has(b) ? getDepth(b, visited) : 0)),
    )
    const depth = maxParentDepth + 1
    depthCache.set(pid, depth)
    return depth
  }

  const nodes: BlockingNode[] = sessions.map((session) => ({
    session,
    isRootBlocker: rootBlockerPids.has(session.pid),
    blockedPids: childrenByPid.get(session.pid) ?? [],
    depth: getDepth(session.pid),
  }))

  // Order root blockers first, then blocked sessions, then remaining sessions
  nodes.sort((a, b) => {
    if (a.isRootBlocker !== b.isRootBlocker) return a.isRootBlocker ? -1 : 1
    if (a.depth !== b.depth) return a.depth - b.depth
    return b.session.durationMs - a.session.durationMs
  })

  return { nodes, rootBlockerPids, blockedCount }
}
