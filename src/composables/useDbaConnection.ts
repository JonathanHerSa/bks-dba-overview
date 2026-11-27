import { computed, onMounted, onUnmounted, shallowRef } from 'vue'
import {
  addNotificationListener,
  applyHostTheme,
  execQuery,
  getAppInfo,
  getConnectionInfo,
  getSchemas,
  getViewContext,
  normalizeEngine,
  removeNotificationListener,
  type AppTheme,
  type ConnectionInfo,
} from '../services/beekeeper'

export function useDbaConnection() {
  const connection = shallowRef<ConnectionInfo | null>(null)
  const schemas = shallowRef<string[]>([])
  const selectedSchema = shallowRef<string>('')
  const loading = shallowRef<boolean>(true)
  const initError = shallowRef<string | null>(null)
  const contextVersion = shallowRef<number>(0)

  let syncTimer: ReturnType<typeof setTimeout> | null = null
  let syncing = false

  const engine = computed(() =>
    connection.value ? normalizeEngine(connection.value.databaseType) : null,
  )

  const isReadOnly = computed(() => Boolean(connection.value?.readOnlyMode))

  function handleThemeChanged(theme: AppTheme) {
    applyHostTheme(theme)
  }

  async function syncConnectionContext(preferContextSchema = false): Promise<void> {
    if (syncing) return
    syncing = true
    try {
      const [connInfo, viewContext] = await Promise.all([
        getConnectionInfo(),
        preferContextSchema ? getViewContext().catch(() => null) : Promise.resolve(null),
      ])

      const prev = connection.value
      const connectionChanged =
        !prev ||
        prev.id !== connInfo.id ||
        prev.databaseName !== connInfo.databaseName ||
        prev.databaseType !== connInfo.databaseType ||
        prev.defaultSchema !== connInfo.defaultSchema ||
        prev.readOnlyMode !== connInfo.readOnlyMode

      connection.value = connInfo
      initError.value = null

      let availableSchemas: string[] = await getSchemas().catch((): string[] => [])
      let activeMysqlDb = ''
      if (connInfo.databaseType === 'mysql' || connInfo.databaseType === 'mariadb') {
        if (availableSchemas.length === 0) {
          const dbRes = await execQuery(
            `SELECT SCHEMA_NAME AS schema_name FROM information_schema.SCHEMATA WHERE SCHEMA_NAME NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') ORDER BY SCHEMA_NAME;`,
          ).catch(() => ({ fields: [], rows: [] }))
          availableSchemas = dbRes.rows
            .map((r) => String(r.schema_name ?? ''))
            .filter((s) => s.length > 0)
        }
        const curRes = await execQuery(`SELECT DATABASE() AS db;`).catch(() => ({
          fields: [],
          rows: [],
        }))
        activeMysqlDb = String(curRes.rows[0]?.db ?? '')
      }

      const schemasChanged =
        availableSchemas.length !== schemas.value.length ||
        availableSchemas.some((s, i) => s !== schemas.value[i])

      if (schemasChanged) {
        schemas.value = availableSchemas
      }

      if (connectionChanged) {
        const contextEntity =
          viewContext?.params && 'entity' in viewContext.params
            ? viewContext.params.entity
            : undefined
        const preferred =
          contextEntity?.schema ||
          connInfo.defaultSchema ||
          activeMysqlDb ||
          connInfo.databaseName ||
          ''
        const nextSchema =
          preferred && (availableSchemas.length === 0 || availableSchemas.includes(preferred))
            ? preferred
            : ''
        selectedSchema.value = nextSchema
      }

      if (connectionChanged || schemasChanged) {
        contextVersion.value += 1
      }
    } catch (err) {
      if (!connection.value) {
        initError.value = err instanceof Error ? err.message : String(err)
      }
    } finally {
      syncing = false
      loading.value = false
    }
  }

  function scheduleSync() {
    if (syncTimer) clearTimeout(syncTimer)
    syncTimer = setTimeout(() => {
      syncTimer = null
      void syncConnectionContext(false)
    }, 150)
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      scheduleSync()
    }
  }

  onMounted(async () => {
    addNotificationListener('themeChanged', handleThemeChanged)
    addNotificationListener('tablesChanged', scheduleSync)
    window.addEventListener('focus', scheduleSync)
    document.addEventListener('visibilitychange', handleVisibilityChange)

    try {
      const appInfo = await getAppInfo()
      applyHostTheme(appInfo.theme)
    } catch {
      // Host theme will use CSS fallbacks if getAppInfo fails during startup
    }

    await syncConnectionContext(true)
  })

  onUnmounted(() => {
    if (syncTimer) clearTimeout(syncTimer)
    removeNotificationListener('themeChanged', handleThemeChanged)
    removeNotificationListener('tablesChanged', scheduleSync as () => void)
    window.removeEventListener('focus', scheduleSync)
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  })

  return {
    connection,
    schemas,
    selectedSchema,
    engine,
    isReadOnly,
    loading,
    initError,
    contextVersion,
    refreshConnection: () => syncConnectionContext(false),
  }
}
