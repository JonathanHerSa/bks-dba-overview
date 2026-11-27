import { execQuery } from '../beekeeper'
import { formatBytes } from '../../utils/formatters'
import {
  formatQualifiedTable,
  isSafePid,
  quoteIdentifier,
  quoteSqlLiteral,
} from '../../utils/sqlSafety'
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
  if (!schema) return `${column} NOT IN ('pg_catalog', 'information_schema', 'pg_toast')`
  return `${column} = ${quoteSqlLiteral(schema)}`
}

export const postgresAdapter: EngineAdapter = {
  engine: 'postgresql',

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
        n.nspname AS schema_name,
        c.relname AS table_name,
        GREATEST(c.reltuples::bigint, 0) AS estimated_rows,
        pg_relation_size(c.oid) AS table_bytes,
        pg_indexes_size(c.oid) AS index_bytes,
        COALESCE(pg_total_relation_size(c.reltoastrelid), 0) AS toast_bytes,
        pg_total_relation_size(c.oid) AS total_bytes
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p')
        AND ${schemaFilter('n.nspname', schema)}
      ORDER BY pg_total_relation_size(c.oid) DESC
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
    const filter = schemaFilter('n.nspname', schema)
    const userTableFilter = schema
      ? `schemaname = ${quoteSqlLiteral(schema)}`
      : `schemaname NOT IN ('pg_catalog', 'information_schema')`

    const [
      missingPkRes,
      dupIndexRes,
      unusedIndexRes,
      seqScanRes,
      bloatRes,
      seqRes,
      staleRes,
      xidRes,
      idleTxRes,
    ] = await Promise.all([
      execQuery(`
        SELECT n.nspname AS schema_name, c.relname AS table_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r'
          AND ${filter}
          AND NOT EXISTS (
            SELECT 1 FROM pg_constraint con
            WHERE con.conrelid = c.oid AND con.contype = 'p'
          )
        ORDER BY n.nspname, c.relname
        LIMIT 100;
      `),
      execQuery(`
        SELECT
          n.nspname AS schema_name,
          t.relname AS table_name,
          array_to_string(array_agg(i.relname ORDER BY i.relname), ', ') AS index_names
        FROM pg_index idx
        JOIN pg_class i ON i.oid = idx.indexrelid
        JOIN pg_class t ON t.oid = idx.indrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE ${filter}
          AND idx.indisvalid
        GROUP BY n.nspname, t.relname, idx.indrelid, idx.indkey::text, idx.indclass::text, idx.indoption::text, pg_get_expr(idx.indexprs, idx.indrelid), pg_get_expr(idx.indpred, idx.indrelid)
        HAVING COUNT(*) > 1
        LIMIT 50;
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT
          s.schemaname AS schema_name,
          s.relname AS table_name,
          s.indexrelname AS index_name,
          pg_relation_size(s.indexrelid) AS index_bytes,
          s.idx_scan
        FROM pg_stat_user_indexes s
        JOIN pg_index idx ON idx.indexrelid = s.indexrelid
        WHERE ${schema ? `s.schemaname = ${quoteSqlLiteral(schema)}` : 'true'}
          AND NOT idx.indisunique
          AND NOT idx.indisprimary
          AND s.idx_scan = 0
          AND pg_relation_size(s.indexrelid) >= 1048576
        ORDER BY pg_relation_size(s.indexrelid) DESC
        LIMIT 50;
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT
          schemaname AS schema_name,
          relname AS table_name,
          seq_scan,
          idx_scan,
          n_live_tup
        FROM pg_stat_user_tables
        WHERE ${userTableFilter}
          AND n_live_tup >= 10000
          AND seq_scan > 100
          AND seq_scan > COALESCE(idx_scan, 0) * 5
        ORDER BY seq_scan DESC
        LIMIT 30;
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT
          schemaname AS schema_name,
          relname AS table_name,
          n_live_tup,
          n_dead_tup,
          ROUND((n_dead_tup::numeric / NULLIF(n_live_tup + n_dead_tup, 0)) * 100, 1) AS dead_pct
        FROM pg_stat_user_tables
        WHERE ${userTableFilter}
          AND n_dead_tup > 1000
          AND (n_dead_tup::numeric / NULLIF(n_live_tup + n_dead_tup, 0)) >= 0.15
        ORDER BY n_dead_tup DESC
        LIMIT 50;
      `),
      execQuery(`
        SELECT
          schemaname AS schema_name,
          sequencename AS seq_name,
          last_value,
          max_value,
          ROUND((last_value::numeric / NULLIF(max_value, 0)) * 100, 2) AS pct_used
        FROM pg_sequences
        WHERE ${userTableFilter}
          AND last_value IS NOT NULL
          AND max_value > 0
          AND (last_value::numeric / max_value) >= 0.70
        ORDER BY pct_used DESC
        LIMIT 50;
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT
          schemaname AS schema_name,
          relname AS table_name,
          n_live_tup,
          n_mod_since_analyze,
          GREATEST(last_analyze, last_autoanalyze) AS last_analyzed
        FROM pg_stat_user_tables
        WHERE ${userTableFilter}
          AND n_live_tup > 500
          AND (
            GREATEST(last_analyze, last_autoanalyze) IS NULL
            OR n_mod_since_analyze > GREATEST(n_live_tup * 0.2, 5000)
          )
        ORDER BY n_mod_since_analyze DESC NULLS LAST
        LIMIT 50;
      `),
      execQuery(`
        SELECT
          datname,
          age(datfrozenxid) AS xid_age,
          ROUND((age(datfrozenxid)::numeric / 2147483647) * 100, 1) AS pct_wrap
        FROM pg_database
        WHERE datname = current_database()
          AND age(datfrozenxid) >= 500000000;
      `).catch(() => ({ fields: [], rows: [] })),
      execQuery(`
        SELECT
          pid::text AS pid,
          COALESCE(usename, '') AS username,
          EXTRACT(EPOCH FROM (clock_timestamp() - xact_start))::bigint AS xact_seconds
        FROM pg_stat_activity
        WHERE state = 'idle in transaction'
          AND xact_start IS NOT NULL
          AND clock_timestamp() - xact_start > interval '5 minutes'
        ORDER BY xact_seconds DESC
        LIMIT 20;
      `).catch(() => ({ fields: [], rows: [] })),
    ])

    for (const row of missingPkRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const qTable = formatQualifiedTable('postgresql', s, t)
      findings.push({
        id: `pg-pk-${s}.${t}`,
        severity: 'critical',
        category: 'missing-pk',
        schema: s,
        table: t,
        title: 'Table without Primary Key',
        detail: `Table ${s}.${t} has no primary key constraint, which harms replication, ORM updates, and row identity.`,
        recommendationSql: `ALTER TABLE ${qTable} ADD COLUMN id BIGSERIAL PRIMARY KEY;`,
      })
    }

    for (const row of xidRes.rows) {
      const db = toStr(row.datname)
      const xidAge = toNum(row.xid_age)
      const pct = toNum(row.pct_wrap)
      findings.push({
        id: `pg-xid-${db}`,
        severity: xidAge >= 1000000000 ? 'critical' : 'warning',
        category: 'xid-wraparound',
        schema: 'pg_database',
        table: db,
        title: `Transaction ID wraparound risk (${pct}%)`,
        detail: `Database ${db} has datfrozenxid age ${xidAge.toLocaleString()}. Aggressive VACUUM FREEZE is needed before reaching 2B.`,
        recommendationSql: 'VACUUM FREEZE;',
      })
    }

    for (const row of idleTxRes.rows) {
      const pid = toStr(row.pid)
      const secs = toNum(row.xact_seconds)
      findings.push({
        id: `pg-idletx-${pid}`,
        severity: secs >= 1800 ? 'critical' : 'warning',
        category: 'idle-in-tx',
        schema: 'pg_stat_activity',
        table: `PID ${pid}`,
        title: `Long idle-in-transaction session (${Math.round(secs / 60)}m)`,
        detail: `PID ${pid} (${toStr(row.username)}) holds an open transaction that blocks autovacuum and retains locks.`,
        recommendationSql: isSafePid(pid) ? `SELECT pg_terminate_backend(${pid});` : undefined,
      })
    }

    for (const row of dupIndexRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const indexes = toStr(row.index_names)
      const candidate = indexes
        .split(',')
        .map((n) => n.trim())
        .filter((n) => n && !n.endsWith('_pkey'))
        .pop()
      const qCandidate = candidate
        ? `${quoteIdentifier('postgresql', s)}.${quoteIdentifier('postgresql', candidate)}`
        : null
      findings.push({
        id: `pg-dup-${s}.${t}-${indexes}`,
        severity: 'warning',
        category: 'duplicate-index',
        schema: s,
        table: t,
        title: 'Duplicate or overlapping indexes',
        detail: `Indexes (${indexes}) on ${s}.${t} share an identical definition. Verify constraints before dropping the redundant one.`,
        recommendationSql: qCandidate ? `DROP INDEX CONCURRENTLY ${qCandidate};` : undefined,
      })
    }

    for (const row of unusedIndexRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const idxName = toStr(row.index_name)
      const bytes = toNum(row.index_bytes)
      const qIdx = `${quoteIdentifier('postgresql', s)}.${quoteIdentifier('postgresql', idxName)}`
      findings.push({
        id: `pg-unused-${s}.${idxName}`,
        severity: bytes >= 50 * 1024 * 1024 ? 'warning' : 'info',
        category: 'unused-index',
        schema: s,
        table: t,
        title: `Unused index (${formatBytes(bytes)})`,
        detail: `Non-unique index ${idxName} on ${s}.${t} has 0 scans since last stats reset.`,
        recommendationSql: `DROP INDEX CONCURRENTLY ${qIdx};`,
      })
    }

    for (const row of seqScanRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      findings.push({
        id: `pg-seqscan-${s}.${t}`,
        severity: 'warning',
        category: 'seq-scan',
        schema: s,
        table: t,
        title: 'High sequential scan ratio',
        detail: `${s}.${t} (${toNum(row.n_live_tup).toLocaleString()} rows) has ${toNum(row.seq_scan).toLocaleString()} seq scans vs ${toNum(row.idx_scan).toLocaleString()} index scans.`,
      })
    }

    for (const row of bloatRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const deadPct = toNum(row.dead_pct)
      const deadTup = toNum(row.n_dead_tup)
      const qTable = formatQualifiedTable('postgresql', s, t)
      findings.push({
        id: `pg-bloat-${s}.${t}`,
        severity: deadPct >= 30 ? 'critical' : 'warning',
        category: 'bloat',
        schema: s,
        table: t,
        title: `High dead tuples (${deadPct}%)`,
        detail: `${deadTup.toLocaleString()} dead tuples detected in ${s}.${t}.`,
        recommendationSql: `VACUUM ANALYZE ${qTable};`,
      })
    }

    for (const row of seqRes.rows) {
      const s = toStr(row.schema_name)
      const seq = toStr(row.seq_name)
      const pct = toNum(row.pct_used)
      findings.push({
        id: `pg-seq-${s}.${seq}`,
        severity: pct >= 85 ? 'critical' : 'warning',
        category: 'sequence-saturation',
        schema: s,
        table: seq,
        title: `Sequence saturation at ${pct}%`,
        detail: `Sequence ${s}.${seq} is at ${toStr(row.last_value)} of ${toStr(row.max_value)}.`,
      })
    }

    for (const row of staleRes.rows) {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      const mods = toNum(row.n_mod_since_analyze)
      const qTable = formatQualifiedTable('postgresql', s, t)
      findings.push({
        id: `pg-stale-${s}.${t}`,
        severity: 'info',
        category: 'stale-stats',
        schema: s,
        table: t,
        title: 'Stale planner statistics',
        detail: row.last_analyzed
          ? `${mods.toLocaleString()} modifications since last analyze (${toStr(row.last_analyzed)}).`
          : `Table ${s}.${t} has never been analyzed.`,
        recommendationSql: `ANALYZE ${qTable};`,
      })
    }

    return findings
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const sql = `
      SELECT
        a.pid::text AS pid,
        COALESCE(a.usename, '') AS username,
        COALESCE(a.datname, '') AS datname,
        COALESCE(a.state, 'unknown') AS state,
        GREATEST(EXTRACT(EPOCH FROM (clock_timestamp() - a.query_start)) * 1000, 0)::bigint AS duration_ms,
        CONCAT_WS(':', a.wait_event_type, a.wait_event) AS wait_event,
        array_to_string(pg_blocking_pids(a.pid), ', ') AS blocked_by,
        COALESCE(a.application_name, '') AS application_name,
        COALESCE(a.client_addr::text, '') AS client_addr,
        COALESCE(a.query, '') AS query
      FROM pg_stat_activity a
      WHERE a.pid <> pg_backend_pid()
        AND a.backend_type = 'client backend'
        AND a.datname = current_database()
      ORDER BY (a.state = 'active') DESC, duration_ms DESC
      LIMIT 200;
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
        SELECT
          s.queryid::text AS query_id,
          s.query,
          s.calls,
          ROUND(s.total_exec_time::numeric, 2) AS total_time_ms,
          ROUND(s.mean_exec_time::numeric, 2) AS mean_time_ms,
          s.rows,
          s.shared_blks_read
        FROM pg_stat_statements s
        JOIN pg_database d ON d.oid = s.dbid
        WHERE d.datname = current_database()
        ORDER BY s.total_exec_time DESC
        LIMIT 50;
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
          extraMetricLabel: 'Disk Blocks Read',
          extraMetricValue: toNum(row.shared_blks_read).toLocaleString(),
        })),
      }
    } catch {
      return {
        available: false,
        unavailableReason: 'pg_stat_statements extension is not enabled or accessible in this database.',
        setupHintSql: 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;',
        entries: [],
      }
    }
  },

  async cancelSession(pid: string): Promise<void> {
    if (!isSafePid(pid)) throw new Error(`Invalid PostgreSQL PID: ${pid}`)
    await execQuery(`SELECT pg_cancel_backend(${pid});`)
  },

  async terminateSession(pid: string): Promise<void> {
    if (!isSafePid(pid)) throw new Error(`Invalid PostgreSQL PID: ${pid}`)
    await execQuery(`SELECT pg_terminate_backend(${pid});`)
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const sql = `
      SELECT
        version() AS version,
        EXTRACT(EPOCH FROM (clock_timestamp() - pg_postmaster_start_time()))::bigint AS uptime_seconds,
        (SELECT COUNT(*)::int FROM pg_stat_activity) AS active_connections,
        (SELECT COUNT(*)::int FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid()) AS active_queries,
        (SELECT COUNT(*)::int FROM pg_stat_activity WHERE state = 'idle in transaction') AS idle_in_tx,
        (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max_connections,
        (SELECT setting FROM pg_settings WHERE name = 'shared_buffers') AS shared_buffers,
        (SELECT setting FROM pg_settings WHERE name = 'work_mem') AS work_mem,
        d.xact_commit,
        d.xact_rollback,
        d.deadlocks,
        d.temp_files,
        d.temp_bytes,
        ROUND(
          (d.blks_hit::numeric / NULLIF(d.blks_hit + d.blks_read, 0)) * 100,
          2
        ) AS cache_hit_ratio
      FROM pg_stat_database d
      WHERE d.datname = current_database();
    `
    const res = await execQuery(sql)
    const row = res.rows[0] ?? {}
    const extra: { label: string; value: string }[] = [
      { label: 'Active Queries', value: toNum(row.active_queries).toLocaleString() },
      { label: 'Idle in Transaction', value: toNum(row.idle_in_tx).toLocaleString() },
      { label: 'Commits / Rollbacks', value: `${toNum(row.xact_commit).toLocaleString()} / ${toNum(row.xact_rollback).toLocaleString()}` },
      { label: 'Deadlocks', value: toNum(row.deadlocks).toLocaleString() },
      { label: 'Temp Files', value: `${toNum(row.temp_files).toLocaleString()} (${formatBytes(toNum(row.temp_bytes))})` },
    ]
    if (row.shared_buffers) extra.push({ label: 'shared_buffers', value: toStr(row.shared_buffers) })
    if (row.work_mem) extra.push({ label: 'work_mem', value: toStr(row.work_mem) })

    return {
      engine: 'PostgreSQL',
      version: toStr(row.version, 'Unknown').split(',')[0],
      uptimeSeconds: toNullableNum(row.uptime_seconds),
      activeConnections: toNullableNum(row.active_connections),
      maxConnections: toNullableNum(row.max_connections),
      cacheHitRatio: toNullableNum(row.cache_hit_ratio),
      extra,
    }
  },
}
