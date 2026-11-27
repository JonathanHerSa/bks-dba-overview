import type {
  ActivitySession,
  EngineCapabilities,
  HealthFinding,
  ServerKpis,
  SupportedEngine,
  TableStorageEntry,
  TopQueriesResult,
} from '../../types/dba'

export interface EngineAdapter {
  readonly engine: SupportedEngine
  getCapabilities(): EngineCapabilities
  fetchStorage(schema?: string): Promise<TableStorageEntry[]>
  fetchHealth(schema?: string): Promise<HealthFinding[]>
  fetchActivity(database?: string): Promise<ActivitySession[]>
  fetchTopQueries(database?: string): Promise<TopQueriesResult>
  cancelSession(pid: string): Promise<void>
  terminateSession(pid: string): Promise<void>
  fetchServerKpis(database?: string): Promise<ServerKpis>
}
