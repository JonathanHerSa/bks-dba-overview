import type { DatabaseType } from '@beekeeperstudio/plugin'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockRunQuery = vi.fn()
const mockGetTables = vi.fn()

vi.mock('@beekeeperstudio/plugin', () => ({
  addNotificationListener: vi.fn(),
  clipboard: { writeText: vi.fn() },
  confirm: vi.fn(),
  getAppInfo: vi.fn(),
  getConnectionInfo: vi.fn(),
  getPrimaryKeys: vi.fn(),
  getSchemas: vi.fn(),
  getTableIndexes: vi.fn(),
  getTables: (...args: unknown[]) => mockGetTables(...args),
  getViewContext: vi.fn(),
  noty: { success: vi.fn(), info: vi.fn(), warning: vi.fn(), error: vi.fn() },
  openTab: vi.fn(),
  removeNotificationListener: vi.fn(),
  requestFileSave: vi.fn(),
  runQuery: (...args: unknown[]) => mockRunQuery(...args),
}))

import { normalizeEngine } from '../beekeeper'
import { getEngineAdapter } from '../engines'

const ALL_BKS_ENGINES: DatabaseType[] = [
  'postgresql',
  'mysql',
  'mariadb',
  'sqlite',
  'sqlserver',
  'oracle',
  'mongodb',
  'cassandra',
  'clickhouse',
  'firebird',
  'bigquery',
  'redshift',
  'duckdb',
  'libsql',
  'redis',
  'surrealdb',
  'trino',
  'snowflake',
]

describe('engine adapters', () => {
  beforeEach(() => {
    mockRunQuery.mockReset()
    mockGetTables.mockReset()
  })

  it('supports every DatabaseType declared by Beekeeper Studio', () => {
    for (const dbType of ALL_BKS_ENGINES) {
      const normalized = normalizeEngine(dbType)
      expect(normalized).toBe(dbType)
      const adapter = getEngineAdapter(normalized!)
      expect(adapter.engine).toBe(dbType)
      expect(adapter.getCapabilities()).toBeDefined()
    }
  })

  it('maps PostgreSQL storage rows correctly', async () => {
    mockRunQuery.mockResolvedValueOnce({
      results: [
        {
          fields: [],
          rows: [
            {
              schema_name: 'public',
              table_name: 'events',
              estimated_rows: '4200',
              table_bytes: 102400,
              index_bytes: 51200,
              toast_bytes: 0,
              total_bytes: 153600,
            },
          ],
        },
      ],
    })

    const adapter = getEngineAdapter('postgresql')
    const rows = await adapter.fetchStorage('public')
    expect(rows[0]).toEqual({
      schema: 'public',
      name: 'events',
      estimatedRows: 4200,
      tableBytes: 102400,
      indexBytes: 51200,
      toastBytes: 0,
      totalBytes: 153600,
    })
  })

  it('handles unavailable pg_stat_statements gracefully', async () => {
    mockRunQuery.mockRejectedValueOnce(new Error('relation "pg_stat_statements" does not exist'))
    const adapter = getEngineAdapter('postgresql')
    const res = await adapter.fetchTopQueries()
    expect(res.available).toBe(false)
    expect(res.setupHintSql).toContain('pg_stat_statements')
    expect(res.entries).toEqual([])
  })

  it('rejects unsafe PID when cancelling PostgreSQL or ClickHouse queries', async () => {
    await expect(getEngineAdapter('postgresql').cancelSession('123; DROP TABLE x')).rejects.toThrow()
    await expect(getEngineAdapter('clickhouse').cancelSession("bad'id")).rejects.toThrow()
    expect(mockRunQuery).not.toHaveBeenCalled()
  })

  it('computes MySQL buffer pool cache hit ratio', async () => {
    mockRunQuery
      .mockResolvedValueOnce({ results: [{ fields: [], rows: [{ version: '8.0.36' }] }] })
      .mockResolvedValueOnce({
        results: [
          {
            fields: [],
            rows: [
              { Variable_name: 'Uptime', Value: '3600' },
              { Variable_name: 'Threads_connected', Value: '12' },
              { Variable_name: 'Innodb_buffer_pool_read_requests', Value: '10000' },
              { Variable_name: 'Innodb_buffer_pool_reads', Value: '50' },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        results: [{ fields: [], rows: [{ Variable_name: 'max_connections', Value: '151' }] }],
      })

    const kpis = await getEngineAdapter('mysql').fetchServerKpis()
    expect(kpis).toMatchObject({
      engine: 'MySQL',
      version: '8.0.36',
      uptimeSeconds: 3600,
      activeConnections: 12,
      maxConnections: 151,
      cacheHitRatio: 99.5,
    })
  })

  it('lists MongoDB collections via SDK getTables fallback', async () => {
    mockGetTables.mockResolvedValueOnce([{ name: 'users', schema: 'prod' }])
    const rows = await getEngineAdapter('mongodb').fetchStorage()
    expect(rows).toEqual([
      {
        schema: 'prod',
        name: 'users',
        estimatedRows: 0,
        tableBytes: 0,
        indexBytes: 0,
        toastBytes: 0,
        totalBytes: 0,
      },
    ])
  })
})
