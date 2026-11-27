import { execQuery } from '../beekeeper'
import { formatQualifiedTable, isSafePid, quoteIdentifier, quoteSqlLiteral } from '../../utils/sqlSafety'
import type {
  ActivitySession,
  EngineCapabilities,
  HealthFinding,
  ServerKpis,
  TableStorageEntry,
  TopQueriesResult,
} from '../../types/dba'
import { toNullableNum, toNum, toOptionalStr, toStr } from './helpers'
import type { EngineAdapter } from './types'

function schemaFilter(column: string, schema?: string): string {
  if (!schema) return `${column} NOT IN ('sys', 'INFORMATION_SCHEMA')`
  return `${column} = ${quoteSqlLiteral(schema)}`
}

export const sqlserverAdapter: EngineAdapter = {
  engine: 'sqlserver',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: true,
      activity: true,
      topQueries: true,
      cancelQuery: false,
      terminateSession: true,
      explain: true,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    const sql = `
      SELECT TOP 250
        s.name AS schema_name,
        t.name AS table_name,
        SUM(CASE WHEN i.index_id IN (0, 1) THEN p.rows ELSE 0 END) AS estimated_rows,
        SUM(CASE WHEN i.index_id IN (0, 1) THEN a.used_pages ELSE 0 END) * 8192 AS table_bytes,
        SUM(CASE WHEN i.index_id > 1 THEN a.used_pages ELSE 0 END) * 8192 AS index_bytes,
        0 AS toast_bytes,
        SUM(a.total_pages) * 8192 AS total_bytes
      FROM sys.tables t
      JOIN sys.schemas s ON s.schema_id = t.schema_id
      JOIN sys.indexes i ON i.object_id = t.object_id
      JOIN sys.partitions p ON p.object_id = i.object_id AND p.index_id = i.index_id
      JOIN sys.allocation_units a ON a.container_id = p.partition_id
      WHERE t.is_ms_shipped = 0
        AND ${schemaFilter('s.name', schema)}
      GROUP BY s.name, t.name
      ORDER BY total_bytes DESC;
    `
    const res = await execQuery(sql)
    return res.rows.map((row) => ({
      schema: toStr(row.schema_name),
      name: toStr(row.table_name),
      estimatedRows: toNum(row.estimated_rows),
      tableBytes: toNum(row.table_bytes),
      indexBytes: toNum(row.index_bytes),
      toastBytes: 0,
      totalBytes: toNum(row.total_bytes),
    }))
  },

  async fetchHealth(schema?: string): Promise<HealthFinding[]> {
    const findings: HealthFinding[] = []
    const filter = schemaFilter('s.name', schema)

    const [missingPkRes, unusedIdxRes, identityRes, staleRes] = await Promise.all([
      execQuery(`
        SELECT TOP 100 s.name AS schema_name, t.name AS table_name
        FROM sys.tables t
        JOIN sys.schemas s ON s.schema_id = t.schema_id
        WHERE t.is_ms_shipped = 0
          AND ${filter}
          AND OBJECTPROPERTY(t.object_id, 'TableHasPrimaryKey') = 0
        ORDER BY s.name, t.name;
      `),
      execQuery(`
        SELECT TOP 50
          s.name AS schema_name,
          t.name AS table_name,
          i.name AS index_name,
          ISNULL(u.user_updates, 0) AS user_updates
        FROM sys.indexes i
        JOIN sys.tables t ON t.object_id = i.object_id
        JOIN sys.schemas s ON s.schema_id = t.schema_id
        LEFT JOIN sys.dm_db_index_usage_stats u
          ON u.object_id = i.object_id AND u.index_id = i.index_id AND u.database_id = DB_ID()
        WHERE t.is_ms_shipped = 0
          AND ${filter}
          AND i.type > 1
          AND i.is_primary_key = 0
          AND i.is_unique_constraint = 0
          AND ISNULL(u.user_seeks, 0) = 0
          AND ISNULL(u.user_scans, 0) = 0
          AND ISNULL(u.user_lookups, 0) = 0
        ORDER BY ISNULL(u.user_updates, 0) DESC;
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT TOP 50
          s.name AS schema_name,
          t.name AS table_name,
          c.name AS column_name,
          TYPE_NAME(c.system_type_id) AS data_type,
          CAST(ic.last_value AS BIGINT) AS current_val,
          CASE TYPE_NAME(c.system_type_id)
            WHEN 'tinyint' THEN 255
            WHEN 'smallint' THEN 32767
            WHEN 'int' THEN 2147483647
            ELSE 9223372036854775807
          END AS max_val
        FROM sys.identity_columns ic
        JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
        JOIN sys.tables t ON t.object_id = ic.object_id
        JOIN sys.schemas s ON s.schema_id = t.schema_id
        WHERE t.is_ms_shipped = 0
          AND ${filter}
          AND ic.last_value IS NOT NULL;
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT TOP 50
          s.name AS schema_name,
          t.name AS table_name,
          st.name AS stat_name,
          sp.modification_counter,
          sp.rows
        FROM sys.tables t
        JOIN sys.schemas s ON s.schema_id = t.schema_id
        JOIN sys.stats st ON st.object_id = t.object_id
        CROSS APPLY sys.dm_db_stats_properties(st.object_id, st.stats_id) sp
        WHERE t.is_ms_shipped = 0
          AND ${filter}
          AND sp.rows > 500
          AND sp.modification_counter > sp.rows * 0.2
        ORDER BY sp.modification_counter DESC;
      `).catch(() => ({ fields: [], rows: [] })),
    ])

    for (const row of missingPkRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const qTable = formatQualifiedTable('sqlserver', s, t)
      findings.push({
        id: `mssql-pk-${s}.${t}`,
        severity: 'critical',
        category: 'missing-pk',
        schema: s,
        table: t,
        title: 'Heap table without Primary Key',
        detail: `Table ${s}.${t} has no primary key constraint.`,
        recommendationSql: `ALTER TABLE ${qTable} ADD id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY;`,
      })
    }

    for (const row of unusedIdxRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const idx = toStr(row.index_name)
      const qTable = formatQualifiedTable('sqlserver', s, t)
      findings.push({
        id: `mssql-unused-${s}.${t}-${idx}`,
        severity: 'info',
        category: 'unused-index',
        schema: s,
        table: t,
        title: `Unused non-clustered index: ${idx}`,
        detail: `Index ${idx} on ${s}.${t} has 0 seeks/scans/lookups (${toNum(row.user_updates).toLocaleString()} writes).`,
        recommendationSql: `DROP INDEX ${quoteIdentifier('sqlserver', idx)} ON ${qTable};`,
      })
    }

    for (const row of identityRes.rows) {
      const current = toNum(row.current_val)
      const maxVal = toNum(row.max_val, 1)
      const pct = Math.round((current / maxVal) * 1000) / 10
      if (pct < 70) continue
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      findings.push({
        id: `mssql-id-${s}.${t}`,
        severity: pct >= 85 ? 'critical' : 'warning',
        category: 'sequence-saturation',
        schema: s,
        table: t,
        title: `IDENTITY saturation at ${pct}%`,
        detail: `Column ${toStr(row.column_name)} (${toStr(row.data_type)}) is at ${current.toLocaleString()} / ${maxVal.toLocaleString()}.`,
      })
    }

    for (const row of staleRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const qTable = formatQualifiedTable('sqlserver', s, t)
      findings.push({
        id: `mssql-stale-${s}.${t}-${toStr(row.stat_name)}`,
        severity: 'info',
        category: 'stale-stats',
        schema: s,
        table: t,
        title: 'Stale query optimizer statistics',
        detail: `${toNum(row.modification_counter).toLocaleString()} modifications on ${s}.${t} (${toStr(row.stat_name)}).`,
        recommendationSql: `UPDATE STATISTICS ${qTable};`,
      })
    }

    return findings
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const sql = `
      SELECT TOP 200
        CAST(s.session_id AS VARCHAR(20)) AS pid,
        COALESCE(s.login_name, '') AS username,
        COALESCE(DB_NAME(r.database_id), DB_NAME(s.database_id), '') AS datname,
        COALESCE(r.status, s.status, 'unknown') AS state,
        COALESCE(r.total_elapsed_time, 0) AS duration_ms,
        COALESCE(r.wait_type, '') AS wait_event,
        CASE WHEN r.blocking_session_id > 0 THEN CAST(r.blocking_session_id AS VARCHAR(20)) ELSE '' END AS blocked_by,
        COALESCE(s.program_name, '') AS application_name,
        COALESCE(s.host_name, '') AS client_addr,
        COALESCE(SUBSTRING(st.text, (r.statement_start_offset / 2) + 1, 2000), '') AS query
      FROM sys.dm_exec_sessions s
      LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
      OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) st
      WHERE s.is_user_process = 1
        AND s.session_id <> @@SPID
        AND COALESCE(r.database_id, s.database_id) = DB_ID()
      ORDER BY duration_ms DESC;
    `
    const res = await execQuery(sql)
    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: toStr(row.datname),
      state: toStr(row.state),
      durationMs: toNum(row.duration_ms),
      waitEvent: toOptionalStr(row.wait_event),
      blockedBy: toOptionalStr(row.blocked_by),
      applicationName: toOptionalStr(row.application_name),
      clientAddr: toOptionalStr(row.client_addr),
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    try {
      const res = await execQuery(`
        SELECT TOP 50
          CONVERT(VARCHAR(64), qs.query_hash, 1) AS query_id,
          SUBSTRING(st.text, (qs.statement_start_offset / 2) + 1, 2000) AS query,
          qs.execution_count AS calls,
          CAST(qs.total_elapsed_time / 1000.0 AS DECIMAL(18, 2)) AS total_time_ms,
          CAST((qs.total_elapsed_time / NULLIF(qs.execution_count, 0)) / 1000.0 AS DECIMAL(18, 2)) AS mean_time_ms,
          qs.total_rows AS rows,
          qs.total_logical_reads AS logical_reads
        FROM sys.dm_exec_query_stats qs
        CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) st
        WHERE st.dbid = DB_ID()
        ORDER BY qs.total_elapsed_time DESC;
      `)
      return {
        available: true,
        entries: res.rows.map((row) => ({
          queryId: toStr(row.query_id),
          query: toStr(row.query),
          calls: toNum(row.calls),
          totalTimeMs: toNum(row.total_time_ms),
          meanTimeMs: toNum(row.mean_time_ms),
          rows: toNum(row.rows),
          extraMetricLabel: 'Logical Reads',
          extraMetricValue: toNum(row.logical_reads).toLocaleString(),
        })),
      }
    } catch {
      return {
        available: false,
        unavailableReason: 'VIEW SERVER STATE permission is required to read sys.dm_exec_query_stats.',
        entries: [],
      }
    }
  },

  async cancelSession(pid: string): Promise<void> {
    if (!isSafePid(pid)) throw new Error(`Invalid SQL Server SPID: ${pid}`)
    await execQuery(`KILL ${pid};`)
  },

  async terminateSession(pid: string): Promise<void> {
    if (!isSafePid(pid)) throw new Error(`Invalid SQL Server SPID: ${pid}`)
    await execQuery(`KILL ${pid};`)
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const sql = `
      SELECT
        @@VERSION AS version,
        (SELECT DATEDIFF(SECOND, sqlserver_start_time, GETDATE()) FROM sys.dm_os_sys_info) AS uptime_seconds,
        (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process = 1) AS active_connections,
        (SELECT CAST(value_in_use AS INT) FROM sys.configurations WHERE name = 'user connections') AS max_connections,
        (
          SELECT TOP 1
            CAST((a.cntr_value * 100.0) / NULLIF(b.cntr_value, 0) AS DECIMAL(5, 2))
          FROM sys.dm_os_performance_counters a
          JOIN sys.dm_os_performance_counters b
            ON a.object_name = b.object_name
          WHERE a.counter_name = 'Buffer cache hit ratio'
            AND b.counter_name = 'Buffer cache hit ratio base'
        ) AS cache_hit_ratio;
    `
    const res = await execQuery(sql)
    const row = res.rows[0] ?? {}
    const rawMax = toNullableNum(row.max_connections)
    return {
      engine: 'SQL Server',
      version: toStr(row.version, 'Unknown').split('\n')[0].trim(),
      uptimeSeconds: toNullableNum(row.uptime_seconds),
      activeConnections: toNullableNum(row.active_connections),
      maxConnections: rawMax && rawMax > 0 ? rawMax : null,
      cacheHitRatio: toNullableNum(row.cache_hit_ratio),
    }
  },
}
