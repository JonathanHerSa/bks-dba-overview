import type { SupportedEngine } from '../types/dba'

const SAFE_IDENTIFIER_RE = /^[a-zA-Z_][a-zA-Z0-9_$-]{0,127}$/
const SAFE_PID_RE = /^[a-zA-Z0-9_-]{1,64}$/
const NUMERIC_PID_RE = /^\d{1,12}$/

/**
 * Validates SQL identifiers before interpolating them into catalog or administrative queries
 * when the plugin SDK bridge does not expose parameterized statements.
 */
export function isSafeIdentifier(value: string): boolean {
  return SAFE_IDENTIFIER_RE.test(value)
}

/**
 * Validates numeric process/session identifiers before running session control commands.
 */
export function isSafePid(pid: string): boolean {
  return NUMERIC_PID_RE.test(pid.trim())
}

/**
 * Validates alphanumeric query/session IDs (e.g. ClickHouse UUID query_id).
 */
export function isSafeQueryId(id: string): boolean {
  return SAFE_PID_RE.test(id.trim())
}

/**
 * Escapes a single SQL literal string safely for catalog filters after validation.
 */
export function quoteSqlLiteral(value: string): string {
  if (!isSafeIdentifier(value)) {
    throw new Error(`Unsafe SQL identifier rejected: "${value}"`)
  }
  return `'${value.replace(/'/g, "''")}'`
}

/**
 * Quotes a validated SQL identifier according to the target database engine dialect.
 */
export function quoteIdentifier(engine: SupportedEngine, identifier: string): string {
  if (!isSafeIdentifier(identifier)) {
    throw new Error(`Unsafe SQL identifier rejected: "${identifier}"`)
  }
  switch (engine) {
    case 'mysql':
    case 'mariadb':
    case 'bigquery':
      return `\`${identifier.replace(/`/g, '``')}\``
    case 'sqlserver':
      return `[${identifier.replace(/\]/g, ']]')}]`
    default:
      return `"${identifier.replace(/"/g, '""')}"`
  }
}

/**
 * Formats a schema-qualified table reference using validated identifiers.
 */
export function formatQualifiedTable(
  engine: SupportedEngine,
  schema: string,
  table: string,
): string {
  const quotedTable = quoteIdentifier(engine, table)
  if (!schema || engine === 'sqlite' || engine === 'libsql') return quotedTable
  return `${quoteIdentifier(engine, schema)}.${quotedTable}`
}

/**
 * Builds a safe EXPLAIN statement for the given engine.
 */
export function buildExplainSql(engine: SupportedEngine, query: string): string {
  const trimmed = query.trim().replace(/;+\s*$/, '')
  switch (engine) {
    case 'postgresql':
    case 'redshift':
      return `EXPLAIN (ANALYZE false, VERBOSE, COSTS)\n${trimmed};`
    case 'mysql':
    case 'mariadb':
    case 'clickhouse':
    case 'duckdb':
    case 'trino':
      return `EXPLAIN ${trimmed};`
    case 'sqlite':
    case 'libsql':
      return `EXPLAIN QUERY PLAN ${trimmed};`
    case 'sqlserver':
      return `SET SHOWPLAN_TEXT ON;\nGO\n${trimmed};\nGO\nSET SHOWPLAN_TEXT OFF;`
    case 'oracle':
      return `EXPLAIN PLAN FOR ${trimmed};\nSELECT * FROM TABLE(DBMS_XPLAN.DISPLAY());`
    default:
      return `EXPLAIN ${trimmed};`
  }
}
