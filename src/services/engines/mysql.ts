import { execQuery } from '../beekeeper'
import { formatBytes } from '../../utils/formatters'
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

function schemaPredicate(column: string, schema?: string, allowNull = false): string {
  if (!schema) {
    const notSys = `${column} NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')`
    return allowNull ? `(${column} IS NULL OR ${notSys})` : notSys
  }
  return `${column} = ${quoteSqlLiteral(schema)}`
}

function createMysqlAdapter(engine: 'mysql' | 'mariadb'): EngineAdapter {
  const label = engine === 'mariadb' ? 'MariaDB' : 'MySQL'

  return {
    engine,

    getCapabilities(): EngineCapabilities {
      return {
        storage: true,
        health: true,
        activity: true,
        topQueries: true,
        cancelQuery: true,
        terminateSession: true,
        explain: true,
        schemas: true,
      }
    },

    async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
      const sql = `
        SELECT
          TABLE_SCHEMA AS schema_name,
          TABLE_NAME AS table_name,
          COALESCE(TABLE_ROWS, 0) AS estimated_rows,
          COALESCE(DATA_LENGTH, 0) AS table_bytes,
          COALESCE(INDEX_LENGTH, 0) AS index_bytes,
          COALESCE(DATA_FREE, 0) AS toast_bytes,
          COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0) AS total_bytes
        FROM information_schema.TABLES
        WHERE TABLE_TYPE = 'BASE TABLE'
          AND ${schemaPredicate('TABLE_SCHEMA', schema)}
        ORDER BY (COALESCE(DATA_LENGTH, 0) + COALESCE(INDEX_LENGTH, 0)) DESC
        LIMIT 250;
      `
      const res = await execQuery(sql)
      return res.rows.map((row) => ({
        schema: toStr(row.schema_name),
        name: toStr(row.table_name),
        estimatedRows: toNum(row.estimated_rows),
        tableBytes: toNum(row.table_bytes),
        indexBytes: toNum(row.index_bytes),
        toastBytes: toNum(row.toast_bytes),
        totalBytes: toNum(row.total_bytes),
      }))
    },

    async fetchHealth(schema?: string): Promise<HealthFinding[]> {
      const findings: HealthFinding[] = []
      const tableFilter = schemaPredicate('t.TABLE_SCHEMA', schema)

      const [missingPkRes, dupIndexRes, unusedIndexRes, bloatRes, autoIncRes] = await Promise.all([
        execQuery(`
          SELECT t.TABLE_SCHEMA AS schema_name, t.TABLE_NAME AS table_name
          FROM information_schema.TABLES t
          WHERE t.TABLE_TYPE = 'BASE TABLE'
            AND ${tableFilter}
            AND NOT EXISTS (
              SELECT 1
              FROM information_schema.TABLE_CONSTRAINTS tc
              WHERE tc.TABLE_SCHEMA = t.TABLE_SCHEMA
                AND tc.TABLE_NAME = t.TABLE_NAME
                AND tc.CONSTRAINT_TYPE = 'PRIMARY KEY'
            )
          ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME
          LIMIT 100;
        `),
        execQuery(`
          SELECT
            TABLE_SCHEMA AS schema_name,
            TABLE_NAME AS table_name,
            GROUP_CONCAT(DISTINCT INDEX_NAME ORDER BY NON_UNIQUE DESC, INDEX_NAME SEPARATOR ', ') AS index_names,
            SUBSTRING_INDEX(
              GROUP_CONCAT(
                CASE WHEN INDEX_NAME <> 'PRIMARY' THEN INDEX_NAME END
                ORDER BY NON_UNIQUE DESC, INDEX_NAME
                SEPARATOR ','
              ),
              ',',
              1
            ) AS drop_candidate,
            cols_sig
          FROM (
            SELECT
              TABLE_SCHEMA,
              TABLE_NAME,
              INDEX_NAME,
              MIN(NON_UNIQUE) AS NON_UNIQUE,
              GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ',') AS cols_sig
            FROM information_schema.STATISTICS
            WHERE ${schemaPredicate('TABLE_SCHEMA', schema)}
            GROUP BY TABLE_SCHEMA, TABLE_NAME, INDEX_NAME
          ) idx_sigs
          GROUP BY TABLE_SCHEMA, TABLE_NAME, cols_sig
          HAVING COUNT(*) > 1
          LIMIT 50;
        `).catch(() => ({ fields: [], rows: [] })),
        execQuery(`
          SELECT
            object_schema AS schema_name,
            object_name AS table_name,
            index_name
          FROM sys.schema_unused_indexes
          WHERE ${schemaPredicate('object_schema', schema)}
          LIMIT 50;
        `).catch(() => ({ fields: [], rows: [] })),
        execQuery(`
          SELECT
            t.TABLE_SCHEMA AS schema_name,
            t.TABLE_NAME AS table_name,
            t.DATA_LENGTH AS data_length,
            t.DATA_FREE AS data_free,
            ROUND((t.DATA_FREE / NULLIF(t.DATA_LENGTH + t.DATA_FREE, 0)) * 100, 1) AS free_pct
          FROM information_schema.TABLES t
          WHERE t.TABLE_TYPE = 'BASE TABLE'
            AND ${tableFilter}
            AND t.DATA_FREE > 10485760
            AND (t.DATA_FREE / NULLIF(t.DATA_LENGTH + t.DATA_FREE, 0)) >= 0.20
          ORDER BY t.DATA_FREE DESC
          LIMIT 50;
        `),
        execQuery(`
          SELECT
            t.TABLE_SCHEMA AS schema_name,
            t.TABLE_NAME AS table_name,
            c.COLUMN_NAME AS column_name,
            c.DATA_TYPE AS data_type,
            t.AUTO_INCREMENT AS current_val,
            CASE LOWER(c.DATA_TYPE)
              WHEN 'tinyint' THEN 127
              WHEN 'smallint' THEN 32767
              WHEN 'mediumint' THEN 8388607
              WHEN 'int' THEN 2147483647
              WHEN 'integer' THEN 2147483647
              ELSE 9223372036854775807
            END AS max_val
          FROM information_schema.TABLES t
          JOIN information_schema.COLUMNS c
            ON c.TABLE_SCHEMA = t.TABLE_SCHEMA
            AND c.TABLE_NAME = t.TABLE_NAME
            AND c.EXTRA LIKE '%auto_increment%'
          WHERE ${tableFilter}
            AND t.AUTO_INCREMENT IS NOT NULL
          HAVING (t.AUTO_INCREMENT / max_val) >= 0.70
          LIMIT 50;
        `).catch(() => ({ fields: [], rows: [] })),
      ])

      for (const row of missingPkRes.rows) {
        const s = toStr(row.schema_name)
        const t = toStr(row.table_name)
        const qTable = formatQualifiedTable(engine, s, t)
        findings.push({
          id: `my-pk-${s}.${t}`,
          severity: 'critical',
          category: 'missing-pk',
          schema: s,
          table: t,
          title: 'Table without Primary Key',
          detail: `Table ${s}.${t} has no PRIMARY KEY, which impacts InnoDB clustering and replication.`,
          recommendationSql: `ALTER TABLE ${qTable} ADD COLUMN id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST;`,
        })
      }

      for (const row of dupIndexRes.rows) {
        const s = toStr(row.schema_name)
        const t = toStr(row.table_name)
        const names = toStr(row.index_names)
        const candidate = toStr(row.drop_candidate)
        const qTable = formatQualifiedTable(engine, s, t)
        findings.push({
          id: `my-dup-${s}.${t}-${names}`,
          severity: 'warning',
          category: 'duplicate-index',
          schema: s,
          table: t,
          title: 'Duplicate indexes on identical columns',
          detail: `Indexes (${names}) on ${s}.${t} cover the same column sequence (${toStr(row.cols_sig)}). Keep the PRIMARY/UNIQUE index and drop the redundant non-unique one.`,
          recommendationSql:
            candidate && candidate !== 'PRIMARY'
              ? `ALTER TABLE ${qTable} DROP INDEX ${quoteIdentifier(engine, candidate)};`
              : undefined,
        })
      }

      for (const row of unusedIndexRes.rows) {
        const s = toStr(row.schema_name)
        const t = toStr(row.table_name)
        const idx = toStr(row.index_name)
        const qTable = formatQualifiedTable(engine, s, t)
        findings.push({
          id: `my-unused-${s}.${t}-${idx}`,
          severity: 'info',
          category: 'unused-index',
          schema: s,
          table: t,
          title: `Unused index: ${idx}`,
          detail: `Index ${idx} on ${s}.${t} has no recorded reads in sys.schema_unused_indexes.`,
          recommendationSql: `ALTER TABLE ${qTable} DROP INDEX ${quoteIdentifier(engine, idx)};`,
        })
      }

      for (const row of bloatRes.rows) {
        const s = toStr(row.schema_name)
        const t = toStr(row.table_name)
        const pct = toNum(row.free_pct)
        const qTable = formatQualifiedTable(engine, s, t)
        findings.push({
          id: `my-bloat-${s}.${t}`,
          severity: pct >= 35 ? 'critical' : 'warning',
          category: 'bloat',
          schema: s,
          table: t,
          title: `Table fragmentation (${pct}% free space)`,
          detail: `${s}.${t} reports ${Math.round(toNum(row.data_free) / (1024 * 1024))} MB of fragmented free space.`,
          recommendationSql: `OPTIMIZE TABLE ${qTable};`,
        })
      }

      for (const row of autoIncRes.rows) {
        const s = toStr(row.schema_name)
        const t = toStr(row.table_name)
        const col = toStr(row.column_name)
        const current = toNum(row.current_val)
        const maxVal = toNum(row.max_val, 1)
        const pct = Math.round((current / maxVal) * 1000) / 10
        const qTable = formatQualifiedTable(engine, s, t)
        findings.push({
          id: `my-seq-${s}.${t}`,
          severity: pct >= 85 ? 'critical' : 'warning',
          category: 'sequence-saturation',
          schema: s,
          table: t,
          title: `AUTO_INCREMENT saturation at ${pct}%`,
          detail: `Column ${col} (${toStr(row.data_type)}) is at ${current.toLocaleString()} / ${maxVal.toLocaleString()}.`,
          recommendationSql: `ALTER TABLE ${qTable} MODIFY COLUMN ${quoteIdentifier(engine, col)} BIGINT UNSIGNED NOT NULL AUTO_INCREMENT;`,
        })
      }

      return findings
    },

    async fetchActivity(database?: string): Promise<ActivitySession[]> {
      const sql = `
        SELECT
          ID AS pid,
          USER AS username,
          COALESCE(DB, '') AS datname,
          COALESCE(STATE, COMMAND) AS state,
          COALESCE(TIME, 0) * 1000 AS duration_ms,
          COALESCE(COMMAND, '') AS command,
          COALESCE(HOST, '') AS host,
          COALESCE(INFO, '') AS query
        FROM information_schema.PROCESSLIST
        WHERE ID <> CONNECTION_ID()
          AND ${schemaPredicate('DB', database, true)}
        ORDER BY (COMMAND <> 'Sleep') DESC, TIME DESC
        LIMIT 200;
      `
      const res = await execQuery(sql)
      return res.rows.map((row) => ({
        pid: toStr(row.pid),
        user: toStr(row.username),
        database: toStr(row.datname),
        state: toStr(row.state),
        durationMs: toNum(row.duration_ms),
        waitEvent: toOptionalStr(row.command),
        clientAddr: toOptionalStr(row.host),
        query: toStr(row.query),
      }))
    },

    async fetchTopQueries(database?: string): Promise<TopQueriesResult> {
      try {
        const res = await execQuery(`
          SELECT
            DIGEST AS query_id,
            COALESCE(SCHEMA_NAME, '') AS schema_name,
            DIGEST_TEXT AS query,
            COUNT_STAR AS calls,
            ROUND(SUM_TIMER_WAIT / 1000000000, 2) AS total_time_ms,
            ROUND(AVG_TIMER_WAIT / 1000000000, 2) AS mean_time_ms,
            SUM_ROWS_SENT AS rows_sent,
            SUM_NO_INDEX_USED AS no_index_used
          FROM performance_schema.events_statements_summary_by_digest
          WHERE DIGEST_TEXT IS NOT NULL
            AND ${schemaPredicate('SCHEMA_NAME', database, true)}
          ORDER BY SUM_TIMER_WAIT DESC
          LIMIT 50;
        `)
        if (res.rows.length === 0) {
          const psRes = await execQuery(`SELECT @@performance_schema AS ps;`).catch(() => ({
            fields: [],
            rows: [],
          }))
          if (psRes.rows[0] && toNum(psRes.rows[0].ps) === 0) {
            return {
              available: false,
              unavailableReason:
                'performance_schema is disabled on this server (@@performance_schema = 0). Enable performance_schema=ON in my.cnf and restart MySQL to collect Top Queries.',
              setupHintSql: "SHOW VARIABLES LIKE 'performance_schema';",
              entries: [],
            }
          }
        }
        return {
          available: true,
          entries: res.rows.map((row) => ({
            queryId: toStr(row.query_id),
            schema: toOptionalStr(row.schema_name),
            query: toStr(row.query),
            calls: toNum(row.calls),
            totalTimeMs: toNum(row.total_time_ms),
            meanTimeMs: toNum(row.mean_time_ms),
            rows: toNum(row.rows_sent),
            extraMetricLabel: 'No-Index Execs',
            extraMetricValue: toNum(row.no_index_used).toLocaleString(),
          })),
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        return {
          available: false,
          unavailableReason: `performance_schema statement digest metrics are unavailable (${reason}).`,
          setupHintSql: "SHOW VARIABLES LIKE 'performance_schema';",
          entries: [],
        }
      }
    },

    async cancelSession(pid: string): Promise<void> {
      if (!isSafePid(pid)) throw new Error(`Invalid ${label} process ID: ${pid}`)
      await execQuery(`KILL QUERY ${pid};`)
    },

    async terminateSession(pid: string): Promise<void> {
      if (!isSafePid(pid)) throw new Error(`Invalid ${label} process ID: ${pid}`)
      await execQuery(`KILL ${pid};`)
    },

    async fetchServerKpis(): Promise<ServerKpis> {
      const statusSql = (table: string) => `
        SELECT VARIABLE_NAME AS Variable_name, VARIABLE_VALUE AS Value
        FROM ${table}
        WHERE VARIABLE_NAME IN (
          'Uptime',
          'Threads_connected',
          'Threads_running',
          'Queries',
          'Slow_queries',
          'Innodb_buffer_pool_read_requests',
          'Innodb_buffer_pool_reads',
          'Innodb_buffer_pool_pages_data',
          'Innodb_buffer_pool_pages_total',
          'Innodb_buffer_pool_pages_dirty',
          'Innodb_row_lock_waits',
          'Innodb_row_lock_time_avg',
          'Created_tmp_tables',
          'Created_tmp_disk_tables',
          'Aborted_connects',
          'Bytes_received',
          'Bytes_sent'
        );
      `
      const [metaRes, statusRes, sysVarsRes] = await Promise.all([
        execQuery(`SELECT VERSION() AS version;`),
        execQuery(statusSql('performance_schema.global_status'))
          .catch(() => execQuery(statusSql('information_schema.GLOBAL_STATUS')))
          .catch(() => ({ fields: [], rows: [] })),
        execQuery(`
          SELECT
            @@max_connections AS Value,
            @@innodb_buffer_pool_size AS buffer_pool_size,
            @@long_query_time AS long_query_time,
            @@read_only AS read_only;
        `),
      ])

      const statusMap = new Map<string, number>()
      for (const row of statusRes.rows) {
        const key = toStr(row.Variable_name ?? row.variable_name)
        const val = toNum(row.Value ?? row.value, Number.NaN)
        if (key && Number.isFinite(val)) statusMap.set(key, val)
      }

      let activeConnections = statusMap.get('Threads_connected') ?? null
      if (activeConnections === null) {
        const procRes = await execQuery(
          `SELECT COUNT(*) AS active_connections FROM information_schema.PROCESSLIST;`,
        ).catch(() => ({ fields: [], rows: [] }))
        activeConnections = toNullableNum(procRes.rows[0]?.active_connections)
      }

      const readRequests = statusMap.get('Innodb_buffer_pool_read_requests') ?? 0
      const diskReads = statusMap.get('Innodb_buffer_pool_reads') ?? 0
      const cacheHitRatio =
        readRequests > 0
          ? Math.round(((readRequests - diskReads) / readRequests) * 10000) / 100
          : null

      const sysRow = sysVarsRes.rows[0] ?? {}
      const maxConnections = toNullableNum(sysRow.Value ?? sysRow.value)
      const uptime = statusMap.get('Uptime') ?? null

      const extra: { label: string; value: string }[] = []
      const threadsRunning = statusMap.get('Threads_running')
      if (threadsRunning !== undefined) {
        extra.push({ label: 'Threads Running', value: threadsRunning.toLocaleString() })
      }
      const queries = statusMap.get('Queries')
      if (queries !== undefined) {
        const qps = uptime && uptime > 0 ? (queries / uptime).toFixed(1) : null
        extra.push({
          label: 'Total Queries',
          value: qps ? `${queries.toLocaleString()} (${qps}/s)` : queries.toLocaleString(),
        })
      }
      const slowQueries = statusMap.get('Slow_queries')
      if (slowQueries !== undefined) {
        extra.push({ label: 'Slow Queries', value: slowQueries.toLocaleString() })
      }
      const poolSize = toNullableNum(sysRow.buffer_pool_size)
      if (poolSize !== null) {
        extra.push({ label: 'InnoDB Buffer Pool', value: formatBytes(poolSize) })
      }
      const pagesData = statusMap.get('Innodb_buffer_pool_pages_data')
      const pagesTotal = statusMap.get('Innodb_buffer_pool_pages_total')
      if (pagesData !== undefined && pagesTotal && pagesTotal > 0) {
        const pct = ((pagesData / pagesTotal) * 100).toFixed(1)
        extra.push({ label: 'Buffer Pool Used', value: `${pct}%` })
      }
      const dirtyPages = statusMap.get('Innodb_buffer_pool_pages_dirty')
      if (dirtyPages !== undefined) {
        extra.push({ label: 'Dirty Pages', value: dirtyPages.toLocaleString() })
      }
      const lockWaits = statusMap.get('Innodb_row_lock_waits')
      const lockAvg = statusMap.get('Innodb_row_lock_time_avg')
      if (lockWaits !== undefined) {
        extra.push({
          label: 'Row Lock Waits',
          value: lockAvg !== undefined ? `${lockWaits.toLocaleString()} (${lockAvg} ms avg)` : lockWaits.toLocaleString(),
        })
      }
      const tmpTotal = statusMap.get('Created_tmp_tables')
      const tmpDisk = statusMap.get('Created_tmp_disk_tables')
      if (tmpTotal !== undefined && tmpDisk !== undefined) {
        const diskPct = tmpTotal > 0 ? ((tmpDisk / tmpTotal) * 100).toFixed(1) : '0.0'
        extra.push({
          label: 'Temp Disk Tables',
          value: `${tmpDisk.toLocaleString()} (${diskPct}%)`,
        })
      }
      const aborted = statusMap.get('Aborted_connects')
      if (aborted !== undefined) {
        extra.push({ label: 'Aborted Connects', value: aborted.toLocaleString() })
      }
      const bytesRx = statusMap.get('Bytes_received')
      const bytesTx = statusMap.get('Bytes_sent')
      if (bytesRx !== undefined && bytesTx !== undefined) {
        extra.push({ label: 'Network In / Out', value: `${formatBytes(bytesRx)} / ${formatBytes(bytesTx)}` })
      }
      const longQueryTime = toNullableNum(sysRow.long_query_time)
      if (longQueryTime !== null) {
        extra.push({ label: 'long_query_time', value: `${longQueryTime}s` })
      }
      if (sysRow.read_only !== undefined) {
        extra.push({ label: 'Server read_only', value: toNum(sysRow.read_only) ? 'ON' : 'OFF' })
      }

      if (statusRes.rows.length === 0) {
        extra.push({ label: 'Status Metrics', value: 'performance_schema.global_status unavailable' })
      }

      return {
        engine: label,
        version: toStr(metaRes.rows[0]?.version, 'Unknown'),
        uptimeSeconds: uptime,
        activeConnections,
        maxConnections,
        cacheHitRatio,
        extra: extra.length > 0 ? extra : undefined,
      }
    },
  }
}

export const mysqlAdapter = createMysqlAdapter('mysql')
export const mariadbAdapter = createMysqlAdapter('mariadb')
