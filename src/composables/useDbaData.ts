import { computed, shallowRef, type Ref } from 'vue'
import { confirm, noty, saveTextFile, type ConnectionInfo } from '../services/beekeeper'
import { getEngineAdapter } from '../services/engines'
import { toCsv } from '../utils/formatters'
import type {
  ActivitySession,
  DbaPillar,
  DbaReportSnapshot,
  EngineCapabilities,
  HealthFinding,
  ServerKpis,
  SupportedEngine,
  TableStorageEntry,
  TopQueriesResult,
} from '../types/dba'

interface UseDbaDataOptions {
  engine: Ref<SupportedEngine | null>
  selectedSchema: Ref<string>
  connection: Ref<ConnectionInfo | null>
  isReadOnly: Ref<boolean>
}

export function useDbaData(options: UseDbaDataOptions) {
  const storage = shallowRef<TableStorageEntry[]>([])
  const health = shallowRef<HealthFinding[]>([])
  const activity = shallowRef<ActivitySession[]>([])
  const topQueries = shallowRef<TopQueriesResult>({ available: false, entries: [] })
  const kpis = shallowRef<ServerKpis | null>(null)

  const loadingPillar = shallowRef<Record<DbaPillar, boolean>>({
    storage: false,
    health: false,
    activity: false,
    queries: false,
    kpis: false,
  })

  const errors = shallowRef<Record<DbaPillar, string | null>>({
    storage: null,
    health: null,
    activity: null,
    queries: null,
    kpis: null,
  })

  const lastUpdatedAt = shallowRef<string | null>(null)

  const capabilities = computed<EngineCapabilities | null>(() =>
    options.engine.value ? getEngineAdapter(options.engine.value).getCapabilities() : null,
  )

  function setPillarLoading(pillar: DbaPillar, value: boolean) {
    loadingPillar.value = { ...loadingPillar.value, [pillar]: value }
  }

  function setPillarError(pillar: DbaPillar, message: string | null) {
    errors.value = { ...errors.value, [pillar]: message }
  }

  async function loadPillar(pillar: DbaPillar): Promise<void> {
    const currentEngine = options.engine.value
    if (!currentEngine) return
    const adapter = getEngineAdapter(currentEngine)
    const schema = options.selectedSchema.value || undefined
    const activeDb =
      currentEngine === 'mysql' || currentEngine === 'mariadb'
        ? schema
        : options.connection.value?.databaseName || undefined

    setPillarLoading(pillar, true)
    setPillarError(pillar, null)

    try {
      switch (pillar) {
        case 'storage':
          storage.value = await adapter.fetchStorage(schema)
          break
        case 'health':
          health.value = await adapter.fetchHealth(schema)
          break
        case 'activity':
          activity.value = await adapter.fetchActivity(activeDb)
          break
        case 'queries':
          topQueries.value = await adapter.fetchTopQueries(activeDb)
          break
        case 'kpis':
          kpis.value = await adapter.fetchServerKpis(activeDb)
          break
      }
      lastUpdatedAt.value = new Date().toLocaleTimeString()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setPillarError(pillar, message)
    } finally {
      setPillarLoading(pillar, false)
    }
  }

  async function loadAllPillars(): Promise<void> {
    await Promise.all([
      loadPillar('storage'),
      loadPillar('health'),
      loadPillar('activity'),
      loadPillar('queries'),
      loadPillar('kpis'),
    ])
  }

  async function handleSessionAction(
    action: 'cancel' | 'terminate',
    session: ActivitySession,
  ): Promise<void> {
    const currentEngine = options.engine.value
    if (!currentEngine) return

    if (options.isReadOnly.value) {
      await noty.warning('Connection is in read-only mode. Session termination is disabled.')
      return
    }

    const actionLabel = action === 'cancel' ? 'Cancel running query' : 'Terminate connection'
    const approved = await confirm(
      `${actionLabel} (PID ${session.pid})?`,
      `User: ${session.user || 'unknown'} · Database: ${session.database || '—'}\n\nThis action cannot be undone.`,
      {
        confirmLabel: action === 'cancel' ? 'Cancel Query' : 'Terminate Session',
        cancelLabel: 'Keep Running',
      },
    )

    if (!approved) return

    const adapter = getEngineAdapter(currentEngine)
    try {
      if (action === 'cancel') {
        await adapter.cancelSession(session.pid)
        await noty.success(`Sent cancel signal to PID ${session.pid}`)
      } else {
        await adapter.terminateSession(session.pid)
        await noty.success(`Terminated session PID ${session.pid}`)
      }
      await loadPillar('activity')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      await noty.error(`Failed to ${action} PID ${session.pid}: ${msg}`)
    }
  }

  async function exportReport(format: 'json' | 'csv', activePillar: DbaPillar): Promise<void> {
    const currentEngine = options.engine.value
    if (!currentEngine) return
    const dbName = options.connection.value?.databaseName || 'database'
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')

    if (format === 'json') {
      const snapshot: DbaReportSnapshot = {
        generatedAt: new Date().toISOString(),
        connectionName: options.connection.value?.connectionName ?? '',
        databaseName: dbName,
        engine: currentEngine,
        schema: options.selectedSchema.value || 'all',
        storage: storage.value,
        health: health.value,
        activity: activity.value,
        topQueries: topQueries.value.entries,
        kpis: kpis.value,
      }
      await saveTextFile(`dba-overview-${dbName}-${stamp}.json`, JSON.stringify(snapshot, null, 2), 'json')
      await noty.success('Exported JSON report')
      return
    }

    let csvData = ''
    if (activePillar === 'storage') {
      csvData = toCsv(
        storage.value.map((r) => ({
          schema: r.schema,
          table: r.name,
          estimated_rows: r.estimatedRows,
          table_bytes: r.tableBytes,
          index_bytes: r.indexBytes,
          toast_bytes: r.toastBytes,
          total_bytes: r.totalBytes,
        })),
      )
    } else if (activePillar === 'health') {
      csvData = toCsv(
        health.value.map((f) => ({
          severity: f.severity,
          category: f.category,
          schema: f.schema,
          table: f.table,
          title: f.title,
          detail: f.detail,
          recommendation_sql: f.recommendationSql ?? '',
        })),
      )
    } else if (activePillar === 'activity') {
      csvData = toCsv(
        activity.value.map((s) => ({
          pid: s.pid,
          user: s.user,
          database: s.database,
          state: s.state,
          duration_ms: s.durationMs,
          wait_event: s.waitEvent ?? '',
          blocked_by: s.blockedBy ?? '',
          application_name: s.applicationName ?? '',
          client_addr: s.clientAddr ?? '',
          query: s.query,
        })),
      )
    } else if (activePillar === 'queries') {
      csvData = toCsv(
        topQueries.value.entries.map((q) => ({
          query_id: q.queryId,
          calls: q.calls,
          total_time_ms: q.totalTimeMs,
          mean_time_ms: q.meanTimeMs,
          rows: q.rows,
          extra_metric: q.extraMetricValue ?? '',
          query: q.query,
        })),
      )
    } else if (kpis.value) {
      csvData = toCsv([
        {
          engine: kpis.value.engine,
          version: kpis.value.version,
          uptime_seconds: kpis.value.uptimeSeconds,
          active_connections: kpis.value.activeConnections,
          max_connections: kpis.value.maxConnections,
          cache_hit_ratio: kpis.value.cacheHitRatio,
        },
      ])
    }

    if (!csvData) {
      await noty.info('No rows available to export for this tab')
      return
    }
    await saveTextFile(`dba-${activePillar}-${dbName}-${stamp}.csv`, csvData, 'csv')
    await noty.success(`Exported ${activePillar} CSV`)
  }

  return {
    storage,
    health,
    activity,
    topQueries,
    kpis,
    capabilities,
    loadingPillar,
    errors,
    lastUpdatedAt,
    loadPillar,
    loadAllPillars,
    handleSessionAction,
    exportReport,
  }
}
