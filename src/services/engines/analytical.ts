import { execQuery, getTables } from '../beekeeper'
import { isSafeQueryId, quoteSqlLiteral } from '../../utils/sqlSafety'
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

export const clickhouseAdapter: EngineAdapter = {
  engine: 'clickhouse',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: true,
      activity: true,
      topQueries: true,
      cancelQuery: true,
      terminateSession: false,
      explain: true,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    const dbFilter = schema
      ? `database = ${quoteSqlLiteral(schema)}`
      : `database NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA')`
    const res = await execQuery(`
      SELECT
        database AS schema_name,
        table AS table_name,
        SUM(rows) AS estimated_rows,
        SUM(data_compressed_bytes) AS table_bytes,
        SUM(primary_key_bytes_in_memory) AS index_bytes,
        0 AS toast_bytes,
        SUM(bytes_on_disk) AS total_bytes
      FROM system.parts
      WHERE active = 1 AND ${dbFilter}
      GROUP BY database, table
      ORDER BY total_bytes DESC
      LIMIT 250
    `)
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
    const dbFilter = schema
      ? `database = ${quoteSqlLiteral(schema)}`
      : `database NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA')`

    const [partsRes, noKeyRes] = await Promise.all([
      execQuery(`
        SELECT database AS schema_name, table AS table_name, COUNT(*) AS part_count
        FROM system.parts
        WHERE active = 1 AND ${dbFilter}
        GROUP BY database, table
        HAVING part_count >= 100
        ORDER BY part_count DESC
        LIMIT 50
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT database AS schema_name, name AS table_name
        FROM system.tables
        WHERE ${dbFilter}
          AND engine LIKE '%MergeTree%'
          AND sorting_key = ''
        LIMIT 50
      `).catch(() => ({ fields: [], rows: [] })),
    ])

    for (const row of partsRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const count = toNum(row.part_count)
      findings.push({
        id: `ch-parts-${s}.${t}`,
        severity: count >= 300 ? 'critical' : 'warning',
        category: 'bloat',
        schema: s,
        table: t,
        title: `Too many active MergeTree parts (${count})`,
        detail: `${s}.${t} has ${count} active parts, which can degrade query speed and trigger "Too many parts".`,
        recommendationSql: `OPTIMIZE TABLE "${s}"."${t}";`,
      })
    }

    for (const row of noKeyRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      findings.push({
        id: `ch-key-${s}.${t}`,
        severity: 'warning',
        category: 'missing-pk',
        schema: s,
        table: t,
        title: 'MergeTree table without ORDER BY / sorting key',
        detail: `Table ${s}.${t} has an empty sorting_key.`,
      })
    }

    return findings
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const res = await execQuery(`
      SELECT
        query_id AS pid,
        user AS username,
        current_database AS datname,
        'active' AS state,
        ROUND(elapsed * 1000) AS duration_ms,
        query
      FROM system.processes
      ORDER BY elapsed DESC
      LIMIT 200
    `)
    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: toStr(row.datname),
      state: toStr(row.state),
      durationMs: toNum(row.duration_ms),
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    try {
      const res = await execQuery(`
        SELECT
          normalized_query_hash AS query_id,
          any(query) AS query,
          COUNT(*) AS calls,
          SUM(query_duration_ms) AS total_time_ms,
          ROUND(AVG(query_duration_ms), 2) AS mean_time_ms,
          SUM(read_rows) AS rows,
          SUM(read_bytes) AS read_bytes
        FROM system.query_log
        WHERE type = 'QueryFinish'
          AND event_date >= today() - 1
        GROUP BY normalized_query_hash
        ORDER BY total_time_ms DESC
        LIMIT 50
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
          extraMetricLabel: 'Bytes Read',
          extraMetricValue: `${Math.round(toNum(row.read_bytes) / (1024 * 1024))} MB`,
        })),
      }
    } catch {
      return {
        available: false,
        unavailableReason: 'system.query_log is disabled or inaccessible.',
        entries: [],
      }
    }
  },

  async cancelSession(pid: string): Promise<void> {
    if (!isSafeQueryId(pid)) throw new Error(`Invalid ClickHouse query_id: ${pid}`)
    await execQuery(`KILL QUERY WHERE query_id = '${pid}';`)
  },

  async terminateSession(): Promise<void> {
    throw new Error('ClickHouse supports cancelling queries by query_id, not terminating client connections.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const res = await execQuery(`
      SELECT
        version() AS version,
        uptime() AS uptime_seconds,
        (SELECT COUNT(*) FROM system.processes) AS active_connections
    `)
    const row = res.rows[0] ?? {}
    return {
      engine: 'ClickHouse',
      version: toStr(row.version, 'Unknown'),
      uptimeSeconds: toNullableNum(row.uptime_seconds),
      activeConnections: toNullableNum(row.active_connections),
      maxConnections: null,
      cacheHitRatio: null,
    }
  },
}

export const duckdbAdapter: EngineAdapter = {
  engine: 'duckdb',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: true,
      activity: false,
      topQueries: false,
      cancelQuery: false,
      terminateSession: false,
      explain: true,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    const filter = schema ? `WHERE schema_name = ${quoteSqlLiteral(schema)}` : ''
    const res = await execQuery(`
      SELECT
        schema_name,
        table_name,
        estimated_size AS estimated_rows,
        0 AS table_bytes,
        0 AS index_bytes,
        0 AS toast_bytes,
        0 AS total_bytes
      FROM duckdb_tables()
      ${filter}
      ORDER BY estimated_size DESC
      LIMIT 250;
    `)
    return res.rows.map((row) => ({
      schema: toStr(row.schema_name),
      name: toStr(row.table_name),
      estimatedRows: toNum(row.estimated_rows),
      tableBytes: 0,
      indexBytes: 0,
      toastBytes: 0,
      totalBytes: 0,
    }))
  },

  async fetchHealth(schema?: string): Promise<HealthFinding[]> {
    const filter = schema ? `AND t.schema_name = ${quoteSqlLiteral(schema)}` : ''
    const res = await execQuery(`
      SELECT t.schema_name, t.table_name
      FROM duckdb_tables() t
      WHERE NOT EXISTS (
        SELECT 1 FROM duckdb_constraints() c
        WHERE c.schema_name = t.schema_name
          AND c.table_name = t.table_name
          AND c.constraint_type = 'PRIMARY KEY'
      )
      ${filter}
      LIMIT 100;
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      return {
        id: `duckdb-pk-${s}.${t}`,
        severity: 'info',
        category: 'missing-pk',
        schema: s,
        table: t,
        title: 'Table without Primary Key',
        detail: `Table ${s}.${t} has no PRIMARY KEY constraint.`,
      }
    })
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    return []
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    return {
      available: false,
      unavailableReason: 'DuckDB is an embedded analytical engine without a persistent query log catalog.',
      entries: [],
    }
  },

  async cancelSession(): Promise<void> {
    throw new Error('DuckDB is embedded and does not support remote session cancellation.')
  },

  async terminateSession(): Promise<void> {
    throw new Error('DuckDB is embedded and does not support session termination.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const [verRes, sizeRes] = await Promise.all([
      execQuery(`SELECT version() AS version;`),
      execQuery(`SELECT database_size FROM pragma_database_size();`).catch(() => ({ fields: [], rows: [] })),
    ])
    const sizeRow = sizeRes.rows[0]
    return {
      engine: 'DuckDB',
      version: toStr(verRes.rows[0]?.version, 'Unknown'),
      uptimeSeconds: null,
      activeConnections: 1,
      maxConnections: 1,
      cacheHitRatio: null,
      extra: sizeRow?.database_size
        ? [{ label: 'Database Size', value: toStr(sizeRow.database_size) }]
        : undefined,
    }
  },
}

export const redshiftAdapter: EngineAdapter = {
  engine: 'redshift',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: true,
      activity: true,
      topQueries: false,
      cancelQuery: true,
      terminateSession: false,
      explain: true,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    const filter = schema ? `WHERE "schema" = ${quoteSqlLiteral(schema)}` : ''
    const res = await execQuery(`
      SELECT
        "schema" AS schema_name,
        "table" AS table_name,
        tbl_rows AS estimated_rows,
        size * 1048576 AS total_bytes
      FROM svv_table_info
      ${filter}
      ORDER BY size DESC
      LIMIT 250;
    `)
    return res.rows.map((row) => {
      const bytes = toNum(row.total_bytes)
      return {
        schema: toStr(row.schema_name),
        name: toStr(row.table_name),
        estimatedRows: toNum(row.estimated_rows),
        tableBytes: bytes,
        indexBytes: 0,
        toastBytes: 0,
        totalBytes: bytes,
      }
    })
  },

  async fetchHealth(schema?: string): Promise<HealthFinding[]> {
    const filter = schema ? `WHERE "schema" = ${quoteSqlLiteral(schema)}` : ''
    const res = await execQuery(`
      SELECT "schema" AS schema_name, "table" AS table_name, unsorted, stats_off
      FROM svv_table_info
      ${filter}
      LIMIT 100;
    `).catch(() => ({ fields: [], rows: [] }))

    const findings: HealthFinding[] = []
    for (const row of res.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const unsorted = toNum(row.unsorted)
      const statsOff = toNum(row.stats_off)
      if (unsorted >= 20) {
        findings.push({
          id: `rs-unsorted-${s}.${t}`,
          severity: 'warning',
          category: 'bloat',
          schema: s,
          table: t,
          title: `Unsorted rows (${unsorted}%)`,
          detail: `Table ${s}.${t} has ${unsorted}% unsorted rows.`,
          recommendationSql: `VACUUM "${s}"."${t}";`,
        })
      }
      if (statsOff >= 10) {
        findings.push({
          id: `rs-stats-${s}.${t}`,
          severity: 'info',
          category: 'stale-stats',
          schema: s,
          table: t,
          title: `Stale statistics (${statsOff}% off)`,
          detail: `Table ${s}.${t} statistics are ${statsOff}% out of date.`,
          recommendationSql: `ANALYZE "${s}"."${t}";`,
        })
      }
    }
    return findings
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const res = await execQuery(`
      SELECT
        pid::text AS pid,
        user_name AS username,
        db_name AS datname,
        status AS state,
        duration / 1000 AS duration_ms,
        query
      FROM stv_recents
      WHERE status = 'Running'
      ORDER BY duration DESC
      LIMIT 100;
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: toStr(row.datname),
      state: toStr(row.state),
      durationMs: toNum(row.duration_ms),
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    return {
      available: false,
      unavailableReason: 'Redshift query history requires STL_QUERY superuser privileges.',
      entries: [],
    }
  },

  async cancelSession(pid: string): Promise<void> {
    if (!isSafeQueryId(pid)) throw new Error(`Invalid Redshift PID: ${pid}`)
    await execQuery(`CANCEL ${pid};`)
  },

  async terminateSession(): Promise<void> {
    throw new Error('Use CANCEL <pid> on Amazon Redshift.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const res = await execQuery(`SELECT version() AS version;`)
    return {
      engine: 'Amazon Redshift',
      version: toStr(res.rows[0]?.version, 'Unknown').split(',')[0],
      uptimeSeconds: null,
      activeConnections: null,
      maxConnections: null,
      cacheHitRatio: null,
    }
  },
}

export const snowflakeAdapter: EngineAdapter = {
  engine: 'snowflake',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: false,
      activity: true,
      topQueries: true,
      cancelQuery: false,
      terminateSession: false,
      explain: true,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    const filter = schema ? `AND TABLE_SCHEMA = ${quoteSqlLiteral(schema)}` : ''
    const res = await execQuery(`
      SELECT
        TABLE_SCHEMA AS schema_name,
        TABLE_NAME AS table_name,
        COALESCE(ROW_COUNT, 0) AS estimated_rows,
        COALESCE(BYTES, 0) AS total_bytes
      FROM INFORMATION_SCHEMA.TABLES
      WHERE TABLE_TYPE = 'BASE TABLE'
        AND TABLE_SCHEMA <> 'INFORMATION_SCHEMA'
        ${filter}
      ORDER BY BYTES DESC NULLS LAST
      LIMIT 250;
    `)
    return res.rows.map((row) => {
      const bytes = toNum(row.total_bytes)
      return {
        schema: toStr(row.schema_name),
        name: toStr(row.table_name),
        estimatedRows: toNum(row.estimated_rows),
        tableBytes: bytes,
        indexBytes: 0,
        toastBytes: 0,
        totalBytes: bytes,
      }
    })
  },

  async fetchHealth(): Promise<HealthFinding[]> {
    return []
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const res = await execQuery(`
      SELECT
        QUERY_ID AS pid,
        USER_NAME AS username,
        DATABASE_NAME AS datname,
        EXECUTION_STATUS AS state,
        TOTAL_ELAPSED_TIME AS duration_ms,
        QUERY_TEXT AS query
      FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY(RESULT_LIMIT => 100))
      WHERE EXECUTION_STATUS = 'RUNNING'
      ORDER BY TOTAL_ELAPSED_TIME DESC;
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: toStr(row.datname),
      state: toStr(row.state),
      durationMs: toNum(row.duration_ms),
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    try {
      const res = await execQuery(`
        SELECT
          QUERY_ID AS query_id,
          QUERY_TEXT AS query,
          1 AS calls,
          TOTAL_ELAPSED_TIME AS total_time_ms,
          TOTAL_ELAPSED_TIME AS mean_time_ms,
          COALESCE(ROWS_PRODUCED, 0) AS rows,
          BYTES_SCANNED AS bytes_scanned
        FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY(RESULT_LIMIT => 50))
        WHERE EXECUTION_STATUS = 'SUCCESS'
        ORDER BY TOTAL_ELAPSED_TIME DESC;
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
          extraMetricLabel: 'Bytes Scanned',
          extraMetricValue: `${Math.round(toNum(row.bytes_scanned) / (1024 * 1024))} MB`,
        })),
      }
    } catch {
      return {
        available: false,
        unavailableReason: 'Snowflake QUERY_HISTORY() requires MONITOR or ACCOUNTADMIN privileges.',
        entries: [],
      }
    }
  },

  async cancelSession(): Promise<void> {
    throw new Error('Use SYSTEM$CANCEL_QUERY in Snowflake.')
  },

  async terminateSession(): Promise<void> {
    throw new Error('Session termination is not supported from Snowflake plugin.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const res = await execQuery(`SELECT CURRENT_VERSION() AS version, CURRENT_WAREHOUSE() AS wh;`)
    const row = res.rows[0] ?? {}
    return {
      engine: 'Snowflake',
      version: toStr(row.version, 'Unknown'),
      uptimeSeconds: null,
      activeConnections: null,
      maxConnections: null,
      cacheHitRatio: null,
      extra: row.wh ? [{ label: 'Current Warehouse', value: toStr(row.wh) }] : undefined,
    }
  },
}

export const bigqueryAdapter: EngineAdapter = {
  engine: 'bigquery',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: false,
      activity: true,
      topQueries: true,
      cancelQuery: false,
      terminateSession: false,
      explain: false,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    if (!schema) {
      const tables = await getTables()
      return tables.map((t) => ({
        schema: t.schema ?? 'default',
        name: t.name,
        estimatedRows: 0,
        tableBytes: 0,
        indexBytes: 0,
        toastBytes: 0,
        totalBytes: 0,
      }))
    }
    const res = await execQuery(`
      SELECT
        table_schema AS schema_name,
        table_name,
        total_rows AS estimated_rows,
        total_logical_bytes AS total_bytes
      FROM \`${schema}\`.INFORMATION_SCHEMA.TABLE_STORAGE
      ORDER BY total_logical_bytes DESC
      LIMIT 250;
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => {
      const bytes = toNum(row.total_bytes)
      return {
        schema: toStr(row.schema_name, schema),
        name: toStr(row.table_name),
        estimatedRows: toNum(row.estimated_rows),
        tableBytes: bytes,
        indexBytes: 0,
        toastBytes: 0,
        totalBytes: bytes,
      }
    })
  },

  async fetchHealth(): Promise<HealthFinding[]> {
    return []
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const res = await execQuery(`
      SELECT
        job_id AS pid,
        user_email AS username,
        '' AS datname,
        state,
        TIMESTAMP_DIFF(CURRENT_TIMESTAMP(), start_time, MILLISECOND) AS duration_ms,
        query
      FROM \`region-us\`.INFORMATION_SCHEMA.JOBS_BY_PROJECT
      WHERE state = 'RUNNING'
      ORDER BY start_time ASC
      LIMIT 100;
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: toStr(row.datname),
      state: toStr(row.state),
      durationMs: toNum(row.duration_ms),
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    try {
      const res = await execQuery(`
        SELECT
          job_id AS query_id,
          query,
          1 AS calls,
          TIMESTAMP_DIFF(end_time, start_time, MILLISECOND) AS total_time_ms,
          TIMESTAMP_DIFF(end_time, start_time, MILLISECOND) AS mean_time_ms,
          0 AS rows,
          total_bytes_billed
        FROM \`region-us\`.INFORMATION_SCHEMA.JOBS_BY_PROJECT
        WHERE creation_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 24 HOUR)
          AND job_type = 'QUERY'
          AND state = 'DONE'
        ORDER BY total_bytes_billed DESC
        LIMIT 50;
      `)
      return {
        available: true,
        entries: res.rows.map((row) => ({
          queryId: toStr(row.query_id),
          query: toStr(row.query),
          calls: 1,
          totalTimeMs: toNum(row.total_time_ms),
          meanTimeMs: toNum(row.mean_time_ms),
          rows: 0,
          extraMetricLabel: 'Bytes Billed',
          extraMetricValue: `${Math.round(toNum(row.total_bytes_billed) / (1024 * 1024))} MB`,
        })),
      }
    } catch {
      return {
        available: false,
        unavailableReason: 'BigQuery INFORMATION_SCHEMA.JOBS requires bigquery.jobs.listAll permission.',
        entries: [],
      }
    }
  },

  async cancelSession(): Promise<void> {
    throw new Error('Cancel BigQuery jobs from Google Cloud Console or bq CLI.')
  },

  async terminateSession(): Promise<void> {
    throw new Error('Session termination is not applicable in BigQuery.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    return {
      engine: 'BigQuery',
      version: 'Managed Serverless',
      uptimeSeconds: null,
      activeConnections: null,
      maxConnections: null,
      cacheHitRatio: null,
    }
  },
}

export const trinoAdapter: EngineAdapter = {
  engine: 'trino',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: false,
      activity: true,
      topQueries: true,
      cancelQuery: false,
      terminateSession: false,
      explain: true,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    const tables = await getTables(schema || undefined)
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
    const res = await execQuery(`
      SELECT
        query_id AS pid,
        "user" AS username,
        COALESCE(catalog, '') AS datname,
        state,
        DATE_DIFF('millisecond', created, CURRENT_TIMESTAMP) AS duration_ms,
        query
      FROM system.runtime.queries
      WHERE state IN ('RUNNING', 'QUEUED', 'PLANNING')
      ORDER BY created ASC
      LIMIT 100
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: toStr(row.datname),
      state: toStr(row.state),
      durationMs: toNum(row.duration_ms),
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    try {
      const res = await execQuery(`
        SELECT
          query_id,
          query,
          1 AS calls,
          DATE_DIFF('millisecond', created, "end") AS total_time_ms,
          analysis_time_ms AS mean_time_ms,
          0 AS rows,
          source
        FROM system.runtime.queries
        WHERE state = 'FINISHED'
        ORDER BY total_time_ms DESC
        LIMIT 50
      `)
      return {
        available: true,
        entries: res.rows.map((row) => ({
          queryId: toStr(row.query_id),
          query: toStr(row.query),
          calls: 1,
          totalTimeMs: toNum(row.total_time_ms),
          meanTimeMs: toNum(row.mean_time_ms),
          rows: 0,
          extraMetricLabel: 'Source',
          extraMetricValue: toOptionalStr(row.source) ?? '—',
        })),
      }
    } catch {
      return {
        available: false,
        unavailableReason: 'system.runtime.queries is not accessible.',
        entries: [],
      }
    }
  },

  async cancelSession(): Promise<void> {
    throw new Error('Use system.runtime.kill_query(query_id, message) in Trino.')
  },

  async terminateSession(): Promise<void> {
    throw new Error('Session termination is not supported in Trino.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const res = await execQuery(`SELECT node_version, COUNT(*) AS nodes FROM system.runtime.nodes GROUP BY node_version;`).catch(
      () => ({ fields: [], rows: [] }),
    )
    const row = res.rows[0] ?? {}
    return {
      engine: 'Trino',
      version: toStr(row.node_version, 'Unknown'),
      uptimeSeconds: null,
      activeConnections: null,
      maxConnections: null,
      cacheHitRatio: null,
      extra: row.nodes ? [{ label: 'Active Nodes', value: toStr(row.nodes) }] : undefined,
    }
  },
}
