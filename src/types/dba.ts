import type { DatabaseType } from '@beekeeperstudio/plugin'

export type DbaPillar = 'storage' | 'health' | 'activity' | 'queries' | 'kpis'

export type SupportedEngine = DatabaseType

export interface EngineCapabilities {
  storage: boolean
  health: boolean
  activity: boolean
  topQueries: boolean
  cancelQuery: boolean
  terminateSession: boolean
  explain: boolean
  schemas: boolean
}

export interface TableStorageEntry {
  schema: string
  name: string
  estimatedRows: number
  tableBytes: number
  indexBytes: number
  toastBytes: number
  totalBytes: number
}

export type HealthSeverity = 'critical' | 'warning' | 'info'

export type HealthCategory =
  | 'missing-pk'
  | 'duplicate-index'
  | 'unused-index'
  | 'bloat'
  | 'sequence-saturation'
  | 'stale-stats'
  | 'xid-wraparound'
  | 'idle-in-tx'
  | 'seq-scan'
  | 'info'

export interface HealthFinding {
  id: string
  severity: HealthSeverity
  category: HealthCategory
  schema: string
  table: string
  title: string
  detail: string
  recommendationSql?: string
}

export interface ActivitySession {
  pid: string
  user: string
  database: string
  state: string
  durationMs: number
  waitEvent?: string
  blockedBy?: string
  applicationName?: string
  clientAddr?: string
  query: string
}

export interface BlockingNode {
  session: ActivitySession
  isRootBlocker: boolean
  blockedPids: string[]
  depth: number
}

export interface TopQueryEntry {
  queryId: string
  schema?: string
  query: string
  calls: number
  totalTimeMs: number
  meanTimeMs: number
  rows: number
  extraMetricLabel?: string
  extraMetricValue?: string
}

export interface TopQueriesResult {
  available: boolean
  unavailableReason?: string
  setupHintSql?: string
  entries: TopQueryEntry[]
}

export interface ServerKpis {
  engine: string
  version: string
  uptimeSeconds: number | null
  activeConnections: number | null
  maxConnections: number | null
  cacheHitRatio: number | null
  extra?: { label: string; value: string }[]
}

export interface DbaReportSnapshot {
  generatedAt: string
  connectionName: string
  databaseName: string
  engine: SupportedEngine
  schema: string
  storage: TableStorageEntry[]
  health: HealthFinding[]
  activity: ActivitySession[]
  topQueries: TopQueryEntry[]
  kpis: ServerKpis | null
}
