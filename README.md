# DBA Overview (`bks-dba-overview`)

A Beekeeper Studio plugin built for database administrators:

1. **Tables & Storage** — Table, index, and total footprint per database/schema using native engine catalogs, with direct shortcuts to **Data** and **Structure** tabs.
2. **Schema & Index Health** — Missing primary keys, duplicate/redundant indexes, unused indexes, bloat/fragmentation, stale planner statistics, and `AUTO_INCREMENT`/sequence saturation with copyable remediation SQL.
3. **Activity & Locks** — Live running sessions, blocking trees, auto-refresh, and safe query cancellation / session termination with confirmation dialogs.
4. **Top Queries** — Most expensive statements by total execution time (`pg_stat_statements`, `performance_schema`, `sys.dm_exec_query_stats`) with `EXPLAIN` shortcuts.
5. **Server KPIs** — Engine version, uptime, active connection utilization, buffer/cache hit ratio, throughput, and engine-specific health counters.

## Development

```bash
pnpm install
pnpm dev
```

Build and test:

```bash
pnpm test
pnpm build
```
