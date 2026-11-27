import { describe, expect, it } from 'vitest'
import {
  buildExplainSql,
  formatQualifiedTable,
  isSafeIdentifier,
  isSafePid,
  isSafeQueryId,
  quoteIdentifier,
  quoteSqlLiteral,
} from '../sqlSafety'

describe('sqlSafety', () => {
  it('accepts valid SQL identifiers and rejects injection attempts', () => {
    expect(isSafeIdentifier('public')).toBe(true)
    expect(isSafeIdentifier('user_orders_2026')).toBe(true)
    expect(isSafeIdentifier('users; DROP TABLE users;--')).toBe(false)
    expect(isSafeIdentifier("a' OR '1'='1")).toBe(false)
    expect(isSafeIdentifier('')).toBe(false)
  })

  it('validates numeric PIDs and alphanumeric query IDs', () => {
    expect(isSafePid('12345')).toBe(true)
    expect(isSafePid('123; SELECT 1')).toBe(false)
    expect(isSafePid('-5')).toBe(false)
    expect(isSafeQueryId('query_2026-abc_01')).toBe(true)
    expect(isSafeQueryId("bad'id")).toBe(false)
  })

  it('quotes identifiers per engine dialect', () => {
    expect(quoteIdentifier('postgresql', 'orders')).toBe('"orders"')
    expect(quoteIdentifier('mysql', 'orders')).toBe('`orders`')
    expect(quoteIdentifier('bigquery', 'orders')).toBe('`orders`')
    expect(quoteIdentifier('sqlserver', 'orders')).toBe('[orders]')
    expect(() => quoteIdentifier('postgresql', 'bad;id')).toThrow()
  })

  it('formats schema-qualified table names and EXPLAIN statements', () => {
    expect(formatQualifiedTable('postgresql', 'public', 'users')).toBe('"public"."users"')
    expect(formatQualifiedTable('mysql', 'app', 'users')).toBe('`app`.`users`')
    expect(formatQualifiedTable('sqlite', 'main', 'users')).toBe('"users"')
    expect(quoteSqlLiteral('public')).toBe("'public'")
    expect(buildExplainSql('postgresql', 'SELECT 1;')).toContain('EXPLAIN (ANALYZE false, VERBOSE, COSTS)')
    expect(buildExplainSql('sqlite', 'SELECT 1')).toBe('EXPLAIN QUERY PLAN SELECT 1;')
  })
})
