import { execQuery, getTables } from '../beekeeper'
import type {
  ActivitySession,
  EngineCapabilities,
  HealthFinding,
  ServerKpis,
  TableStorageEntry,
  TopQueriesResult,
} from '../../types/dba'
import { toStr } from './helpers'
import type { EngineAdapter } from './types'

function createSdkInventoryAdapter(
  engine: 'mongodb' | 'cassandra' | 'redis' | 'surrealdb',
  displayName: string,
): EngineAdapter {
  return {
    engine,

    getCapabilities(): EngineCapabilities {
      return {
        storage: true,
        health: false,
        activity: false,
        topQueries: false,
        cancelQuery: false,
        terminateSession: false,
        explain: false,
        schemas: engine === 'cassandra' || engine === 'surrealdb',
      }
    },

    async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
      const tables = await getTables(schema || undefined).catch(() => [])
      return tables.map((t) => ({
        schema: t.schema ?? schema ?? 'default',
        name: t.name,
        estimatedRows: 0,
        tableBytes: 0,
        indexBytes: 0,
        toastBytes: 0,
        totalBytes: 0,
      }))
    },

    async fetchHealth(): Promise<HealthFinding[]> {
      return []
    },

    async fetchActivity(): Promise<ActivitySession[]> {
      return []
    },

    async fetchTopQueries(): Promise<TopQueriesResult> {
      return {
        available: false,
        unavailableReason: `${displayName} does not expose SQL-style statement statistics via the plugin bridge.`,
        entries: [],
      }
    },

    async cancelSession(): Promise<void> {
      throw new Error(`Session cancellation is not supported for ${displayName}.`)
    },

    async terminateSession(): Promise<void> {
      throw new Error(`Session termination is not supported for ${displayName}.`)
    },

    async fetchServerKpis(): Promise<ServerKpis> {
      if (engine === 'cassandra') {
        const res = await execQuery(`SELECT release_version, cluster_name FROM system.local;`).catch(
          () => ({ fields: [], rows: [] }),
        )
        const row = res.rows[0] ?? {}
        return {
          engine: displayName,
          version: toStr(row.release_version, 'Unknown'),
          uptimeSeconds: null,
          activeConnections: null,
          maxConnections: null,
          cacheHitRatio: null,
          extra: row.cluster_name ? [{ label: 'Cluster', value: toStr(row.cluster_name) }] : undefined,
        }
      }

      return {
        engine: displayName,
        version: 'Connected',
        uptimeSeconds: null,
        activeConnections: null,
        maxConnections: null,
        cacheHitRatio: null,
      }
    },
  }
}

export const mongodbAdapter = createSdkInventoryAdapter('mongodb', 'MongoDB')
export const cassandraAdapter = createSdkInventoryAdapter('cassandra', 'Cassandra')
export const redisAdapter = createSdkInventoryAdapter('redis', 'Redis')
export const surrealdbAdapter = createSdkInventoryAdapter('surrealdb', 'SurrealDB')
