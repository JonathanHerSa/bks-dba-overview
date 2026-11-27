import { execQuery } from '../beekeeper'
import { quoteSqlLiteral } from '../../utils/sqlSafety'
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

export const oracleAdapter: EngineAdapter = {
  engine: 'oracle',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: true,
      activity: true,
      topQueries: false,
      cancelQuery: false,
      terminateSession: false,
      explain: true,
      schemas: true,
    }
  },

  async fetchStorage(schema?: string): Promise<TableStorageEntry[]> {
    const ownerFilter = schema
      ? `t.OWNER = ${quoteSqlLiteral(schema.toUpperCase())}`
      : `t.OWNER NOT IN ('SYS', 'SYSTEM', 'XDB', 'OUTLN', 'MDSYS')`
    const res = await execQuery(`
      SELECT
        t.OWNER AS schema_name,
        t.TABLE_NAME AS table_name,
        NVL(t.NUM_ROWS, 0) AS estimated_rows,
        NVL(s.BYTES, 0) AS total_bytes
      FROM ALL_TABLES t
      LEFT JOIN USER_SEGMENTS s ON s.SEGMENT_NAME = t.TABLE_NAME AND s.SEGMENT_TYPE = 'TABLE'
      WHERE ${ownerFilter}
      ORDER BY NVL(s.BYTES, 0) DESC
      FETCH FIRST 250 ROWS ONLY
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
    const ownerFilter = schema
      ? `t.OWNER = ${quoteSqlLiteral(schema.toUpperCase())}`
      : `t.OWNER NOT IN ('SYS', 'SYSTEM', 'XDB', 'OUTLN', 'MDSYS')`
    const res = await execQuery(`
      SELECT t.OWNER AS schema_name, t.TABLE_NAME AS table_name
      FROM ALL_TABLES t
      WHERE ${ownerFilter}
        AND NOT EXISTS (
          SELECT 1 FROM ALL_CONSTRAINTS c
          WHERE c.OWNER = t.OWNER AND c.TABLE_NAME = t.TABLE_NAME AND c.CONSTRAINT_TYPE = 'P'
        )
      FETCH FIRST 100 ROWS ONLY
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => {
      const s = toStr(row.schema_name)
      const t = toStr(row.table_name)
      return {
        id: `ora-pk-${s}.${t}`,
        severity: 'critical',
        category: 'missing-pk',
        schema: s,
        table: t,
        title: 'Table without Primary Key',
        detail: `Table ${s}.${t} has no PRIMARY KEY constraint.`,
      }
    })
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const res = await execQuery(`
      SELECT
        s.SID || ',' || s.SERIAL# AS pid,
        NVL(s.USERNAME, 'BACKGROUND') AS username,
        NVL(s.SCHEMANAME, '') AS datname,
        s.STATUS AS state,
        NVL(s.LAST_CALL_ET, 0) * 1000 AS duration_ms,
        NVL(s.EVENT, '') AS wait_event,
        CASE WHEN s.BLOCKING_SESSION IS NOT NULL THEN TO_CHAR(s.BLOCKING_SESSION) ELSE '' END AS blocked_by,
        NVL(s.PROGRAM, '') AS application_name,
        NVL(q.SQL_TEXT, '') AS query
      FROM V$SESSION s
      LEFT JOIN V$SQL q ON q.SQL_ID = s.SQL_ID AND q.CHILD_NUMBER = s.SQL_CHILD_NUMBER
      WHERE s.TYPE = 'USER'
      ORDER BY s.LAST_CALL_ET DESC
      FETCH FIRST 150 ROWS ONLY
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: toStr(row.datname),
      state: toStr(row.state),
      durationMs: toNum(row.duration_ms),
      waitEvent: toOptionalStr(row.wait_event),
      blockedBy: toOptionalStr(row.blocked_by),
      applicationName: toOptionalStr(row.application_name),
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    return {
      available: false,
      unavailableReason: 'Oracle V$SQLSTATS access requires SELECT_CATALOG_ROLE.',
      entries: [],
    }
  },

  async cancelSession(): Promise<void> {
    throw new Error('Use ALTER SYSTEM CANCEL SQL in Oracle.')
  },

  async terminateSession(): Promise<void> {
    throw new Error('Use ALTER SYSTEM KILL SESSION in Oracle.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const [verRes, sessRes] = await Promise.all([
      execQuery(`SELECT BANNER AS version FROM V$VERSION WHERE ROWNUM = 1`).catch(() => ({ fields: [], rows: [] })),
      execQuery(`SELECT COUNT(*) AS cnt FROM V$SESSION WHERE TYPE = 'USER'`).catch(() => ({ fields: [], rows: [] })),
    ])
    return {
      engine: 'Oracle',
      version: toStr(verRes.rows[0]?.version, 'Unknown'),
      uptimeSeconds: null,
      activeConnections: toNullableNum(sessRes.rows[0]?.cnt),
      maxConnections: null,
      cacheHitRatio: null,
    }
  },
}

export const firebirdAdapter: EngineAdapter = {
  engine: 'firebird',

  getCapabilities(): EngineCapabilities {
    return {
      storage: true,
      health: true,
      activity: true,
      topQueries: false,
      cancelQuery: false,
      terminateSession: false,
      explain: false,
      schemas: false,
    }
  },

  async fetchStorage(): Promise<TableStorageEntry[]> {
    const res = await execQuery(`
      SELECT TRIM(RDB$RELATION_NAME) AS table_name
      FROM RDB$RELATIONS
      WHERE RDB$SYSTEM_FLAG = 0 AND RDB$VIEW_BLR IS NULL
      ORDER BY RDB$RELATION_NAME
    `)
    return res.rows.map((row) => ({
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
    const res = await execQuery(`
      SELECT TRIM(r.RDB$RELATION_NAME) AS table_name
      FROM RDB$RELATIONS r
      WHERE r.RDB$SYSTEM_FLAG = 0
        AND r.RDB$VIEW_BLR IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM RDB$RELATION_CONSTRAINTS rc
          WHERE rc.RDB$RELATION_NAME = r.RDB$RELATION_NAME
            AND rc.RDB$CONSTRAINT_TYPE = 'PRIMARY KEY'
        )
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => {
      const t = toStr(row.table_name)
      return {
        id: `fb-pk-${t}`,
        severity: 'warning',
        category: 'missing-pk',
        schema: 'main',
        table: t,
        title: 'Table without Primary Key',
        detail: `Relation ${t} has no PRIMARY KEY constraint.`,
      }
    })
  },

  async fetchActivity(): Promise<ActivitySession[]> {
    const res = await execQuery(`
      SELECT
        CAST(s.MON$STATEMENT_ID AS VARCHAR(20)) AS pid,
        TRIM(a.MON$USER) AS username,
        'active' AS state,
        COALESCE(s.MON$SQL_TEXT, '') AS query
      FROM MON$STATEMENTS s
      JOIN MON$ATTACHMENTS a ON a.MON$ATTACHMENT_ID = s.MON$ATTACHMENT_ID
      WHERE s.MON$STATE = 1
    `).catch(() => ({ fields: [], rows: [] }))

    return res.rows.map((row) => ({
      pid: toStr(row.pid),
      user: toStr(row.username),
      database: 'main',
      state: toStr(row.state),
      durationMs: 0,
      query: toStr(row.query),
    }))
  },

  async fetchTopQueries(): Promise<TopQueriesResult> {
    return {
      available: false,
      unavailableReason: 'Firebird does not expose historical query statistics.',
      entries: [],
    }
  },

  async cancelSession(): Promise<void> {
    throw new Error('Use DELETE FROM MON$STATEMENTS in Firebird.')
  },

  async terminateSession(): Promise<void> {
    throw new Error('Use DELETE FROM MON$ATTACHMENTS in Firebird.')
  },

  async fetchServerKpis(): Promise<ServerKpis> {
    const res = await execQuery(`SELECT RDB$GET_CONTEXT('SYSTEM', 'ENGINE_VERSION') AS version FROM RDB$DATABASE;`).catch(
      () => ({ fields: [], rows: [] }),
    )
    return {
      engine: 'Firebird',
      version: toStr(res.rows[0]?.version, 'Unknown'),
      uptimeSeconds: null,
      activeConnections: null,
      maxConnections: null,
      cacheHitRatio: null,
    }
  },
}
