import { execQuery } from '../beekeeper'
import { formatQualifiedTable, isSafeIdentifier, quoteSqlLiteral } from '../../utils/sqlSafety'
import type {
  ActivitySession,
  EngineCapabilities,
  HealthFinding,
  ServerKpis,
  TableStorageEntry,
  TopQueriesResult,
} from '../../types/dba'
import { toNullableNum, toNum, toStr } from './helpers'
import type { EngineAdapter } from './types'

function createSqliteAdapter(engine: 'sqlite' | 'libsql'): EngineAdapter {
  const label = engine === 'libsql' ? 'LibSQL' : 'SQLite'

  return {
    engine,

    getCapabilities(): EngineCapabilities {
      return {
        storage: true,
        health: true,
        activity: false,
        topQueries: false,
        cancelQuery: false,
        terminateSession: false,
        explain: true,
        schemas: false,
      }
    },

    async fetchStorage(): Promise<TableStorageEntry[]> {
      try {
        const dbstatRes = await execQuery(`
          SELECT
            name AS table_name,
            SUM(pgsize) AS total_bytes
          FROM dbstat
          WHERE name NOT LIKE 'sqlite_%'
          GROUP BY name
          ORDER BY total_bytes DESC
          LIMIT 250;
        `)
        if (dbstatRes.rows.length > 0) {
          return dbstatRes.rows.map((row) => ({
            schema: 'main',
            name: toStr(row.table_name),
            estimatedRows: 0,
            tableBytes: toNum(row.total_bytes),
            indexBytes: 0,
            toastBytes: 0,
            totalBytes: toNum(row.total_bytes),
          }))
        }
      } catch {
        // dbstat virtual table not compiled in
      }

      const tablesRes = await execQuery(`
        SELECT name AS table_name
        FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
        ORDER BY name;
      `)
      return tablesRes.rows.map((row) => ({
        schema: 'main',
        name: toStr(row.table_name),
        estimatedRows: 0,
        tableBytes: 0,
        indexBytes: 0,
        toastBytes: 0,
        totalBytes: 0,
      }))
    },

    async fetchHealth(): Promise<HealthFinding[]> {
      const findings: HealthFinding[] = []
      const tablesRes = await execQuery(`
        SELECT name AS table_name
        FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
        ORDER BY name
        LIMIT 100;
      `)

      for (const row of tablesRes.rows) {
        const tableName = toStr(row.table_name)
        if (!isSafeIdentifier(tableName)) continue
        const literal = quoteSqlLiteral(tableName)

        const [colsRes, idxListRes] = await Promise.all([
          execQuery(`SELECT * FROM pragma_table_info(${literal});`),
          execQuery(`SELECT * FROM pragma_index_list(${literal});`).catch(() => ({ fields: [], rows: [] })),
        ])

        const hasPk = colsRes.rows.some((c) => toNum(c.pk) > 0)
        if (!hasPk) {
          findings.push({
            id: `sqlite-pk-${tableName}`,
            severity: 'warning',
            category: 'missing-pk',
            schema: 'main',
            table: tableName,
            title: 'Table without explicit Primary Key',
            detail: `Table ${tableName} relies on implicit rowid without an explicit PRIMARY KEY constraint.`,
            recommendationSql: `-- Recreate ${formatQualifiedTable(engine, 'main', tableName)} with an INTEGER PRIMARY KEY column`,
          })
        }

        const sigMap = new Map<string, string[]>()
        for (const idx of idxListRes.rows) {
          const idxName = toStr(idx.name)
          if (!isSafeIdentifier(idxName) || idxName.startsWith('sqlite_autoindex_')) continue
          const idxCols = await execQuery(`SELECT * FROM pragma_index_info(${quoteSqlLiteral(idxName)});`).catch(
            () => ({ fields: [], rows: [] }),
          )
          const sig = idxCols.rows.map((c) => toStr(c.name)).join(',')
          if (sig) {
            const list = sigMap.get(sig) ?? []
            list.push(idxName)
            sigMap.set(sig, list)
          }
        }
        for (const [sig, names] of sigMap.entries()) {
          if (names.length > 1) {
            findings.push({
              id: `sqlite-dup-${tableName}-${names.join(',')}`,
              severity: 'warning',
              category: 'duplicate-index',
              schema: 'main',
              table: tableName,
              title: 'Duplicate indexes on identical columns',
              detail: `Indexes (${names.join(', ')}) on ${tableName} cover (${sig}).`,
            })
          }
        }
      }

      return findings
    },

    async fetchActivity(): Promise<ActivitySession[]> {
      return []
    },

    async fetchTopQueries(): Promise<TopQueriesResult> {
      return {
        available: false,
        unavailableReason: `${label} is an embedded engine without a server-side query stats catalog.`,
        entries: [],
      }
    },

    async cancelSession(): Promise<void> {
      throw new Error(`${label} does not support cancelling remote sessions.`)
    },

    async terminateSession(): Promise<void> {
      throw new Error(`${label} does not support terminating sessions.`)
    },

    async fetchServerKpis(): Promise<ServerKpis> {
      const [verRes, pageCountRes, pageSizeRes, journalRes] = await Promise.all([
        execQuery(`SELECT sqlite_version() AS version;`),
        execQuery(`SELECT page_count FROM pragma_page_count();`),
        execQuery(`SELECT page_size FROM pragma_page_size();`),
        execQuery(`SELECT journal_mode FROM pragma_journal_mode();`).catch(() => ({ fields: [], rows: [] })),
      ])

      const pageCount = toNullableNum(pageCountRes.rows[0]?.page_count)
      const pageSize = toNullableNum(pageSizeRes.rows[0]?.page_size)
      const dbBytes = pageCount !== null && pageSize !== null ? pageCount * pageSize : null
      const journalMode = toStr(journalRes.rows[0]?.journal_mode)

      const extra: { label: string; value: string }[] = []
      if (dbBytes !== null) {
        extra.push({ label: 'Database File Size', value: `${(dbBytes / (1024 * 1024)).toFixed(2)} MB` })
      }
      if (journalMode) {
        extra.push({ label: 'Journal Mode', value: journalMode.toUpperCase() })
      }

      return {
        engine: label,
        version: toStr(verRes.rows[0]?.version, 'Unknown'),
        uptimeSeconds: null,
        activeConnections: 1,
        maxConnections: 1,
        cacheHitRatio: null,
        extra: extra.length > 0 ? extra : undefined,
      }
    },
  }
}

export const sqliteAdapter = createSqliteAdapter('sqlite')
export const libsqlAdapter = createSqliteAdapter('libsql')
