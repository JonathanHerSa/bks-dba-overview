import { describe, expect, it } from 'vitest'
import {
  formatBytes,
  formatDurationMs,
  formatNumber,
  formatPercent,
  formatUptime,
  toCsv,
  truncateSql,
} from '../formatters'

describe('formatters', () => {
  it('formats bytes across binary units', () => {
    expect(formatBytes(null)).toBe('—')
    expect(formatBytes(-1)).toBe('—')
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB')
  })

  it('formats numbers and percentages', () => {
    expect(formatNumber(123456)).toBe('123,456')
    expect(formatNumber(undefined)).toBe('—')
    expect(formatPercent(99.123, 2)).toBe('99.12%')
    expect(formatPercent(null)).toBe('—')
  })

  it('formats durations and uptimes', () => {
    expect(formatDurationMs(450)).toBe('450 ms')
    expect(formatDurationMs(3500)).toBe('3.5 s')
    expect(formatDurationMs(125_000)).toBe('2m 5s')
    expect(formatUptime(90061)).toBe('1d 1h 1m')
    expect(formatUptime(null)).toBe('—')
  })

  it('truncates SQL cleanly', () => {
    expect(truncateSql('SELECT   1   FROM   dual', 50)).toBe('SELECT 1 FROM dual')
    expect(truncateSql('SELECT * FROM very_long_table_name_here', 15)).toBe('SELECT * FROM …')
  })

  it('serializes CSV with proper RFC 4180 escaping', () => {
    const csv = toCsv([
      { name: 'users', note: 'hello, "world"' },
      { name: 'orders', note: null },
    ])
    expect(csv).toBe('name,note\nusers,"hello, ""world"""\norders,')
    expect(toCsv([])).toBe('')
  })
})
