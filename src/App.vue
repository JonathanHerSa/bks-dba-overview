<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import ActivityView from './components/ActivityView.vue'
import DbaHeader from './components/DbaHeader.vue'
import DbaTabs from './components/DbaTabs.vue'
import HealthView from './components/HealthView.vue'
import KpisView from './components/KpisView.vue'
import StorageView from './components/StorageView.vue'
import TopQueriesView from './components/TopQueriesView.vue'
import { useAutoRefresh } from './composables/useAutoRefresh'
import { useDbaConnection } from './composables/useDbaConnection'
import { useDbaData } from './composables/useDbaData'
import type { DbaPillar } from './types/dba'
import { computeBlockingTree } from './utils/blockingTree'

const activePillar = shallowRef<DbaPillar>('storage')

const {
  connection,
  schemas,
  selectedSchema,
  engine,
  isReadOnly,
  loading: connLoading,
  initError,
  contextVersion,
  refreshConnection,
} = useDbaConnection()

const {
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
} = useDbaData({
  engine,
  selectedSchema,
  connection,
  isReadOnly,
})

const { intervalSec: autoRefreshSec } = useAutoRefresh(() => loadPillar(activePillar.value))

watch(
  [engine, contextVersion],
  ([newEngine]) => {
    if (newEngine) {
      void loadAllPillars()
    }
  },
  { immediate: true },
)

async function handleManualRefresh() {
  await refreshConnection()
  await loadPillar(activePillar.value)
}

watch(selectedSchema, () => {
  if (!engine.value) return
  if (engine.value === 'mysql' || engine.value === 'mariadb') {
    void loadAllPillars()
    return
  }
  void loadPillar('storage')
  void loadPillar('health')
})

const isCurrentLoading = computed(() => loadingPillar.value[activePillar.value])

const healthCriticalCount = computed(
  () => health.value.filter((f) => f.severity === 'critical').length,
)

const blockedCount = computed(() => computeBlockingTree(activity.value).blockedCount)
</script>

<template>
  <div class="flex h-full flex-col">
    <DbaHeader
      :connection="connection"
      :schemas="schemas"
      :selected-schema="selectedSchema"
      :auto-refresh-sec="autoRefreshSec"
      :is-loading="isCurrentLoading"
      :is-read-only="isReadOnly"
      :last-updated-at="lastUpdatedAt"
      @update:selected-schema="selectedSchema = $event"
      @update:auto-refresh-sec="autoRefreshSec = $event"
      @refresh="handleManualRefresh"
      @export-csv="exportReport('csv', activePillar)"
      @export-json="exportReport('json', activePillar)"
    />

    <DbaTabs
      :active-pillar="activePillar"
      :table-count="storage.length"
      :health-critical-count="healthCriticalCount"
      :health-total-count="health.length"
      :blocked-count="blockedCount"
      :activity-count="activity.length"
      :top-queries-count="topQueries.entries.length"
      @update:active-pillar="activePillar = $event"
    />

    <main class="flex-1 overflow-auto p-4">
      <div v-if="connLoading" class="text-xs" style="color: var(--dba-muted)">
        Connecting to Beekeeper Studio...
      </div>

      <div
        v-else-if="initError"
        class="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400"
      >
        {{ initError }}
      </div>

      <div
        v-else-if="!engine"
        class="rounded border p-4 text-xs"
        style="border-color: var(--dba-border); color: var(--dba-muted)"
      >
        No supported database connection active.
      </div>

      <template v-else>
        <StorageView
          v-if="activePillar === 'storage'"
          :entries="storage"
          :grouped="!selectedSchema"
          :loading="loadingPillar.storage"
          :error="errors.storage"
          @select-scope="selectedSchema = $event"
        />
        <HealthView
          v-else-if="activePillar === 'health'"
          :findings="health"
          :grouped="!selectedSchema"
          :loading="loadingPillar.health"
          :error="errors.health"
          @select-scope="selectedSchema = $event"
        />
        <ActivityView
          v-else-if="activePillar === 'activity'"
          :sessions="activity"
          :grouped="!selectedSchema"
          :capabilities="capabilities"
          :is-read-only="isReadOnly"
          :loading="loadingPillar.activity"
          :error="errors.activity"
          @action="(action, session) => handleSessionAction(action, session)"
          @select-scope="selectedSchema = $event"
        />
        <TopQueriesView
          v-else-if="activePillar === 'queries'"
          :result="topQueries"
          :grouped="!selectedSchema"
          :engine="engine"
          :capabilities="capabilities"
          :loading="loadingPillar.queries"
          :error="errors.queries"
          @select-scope="selectedSchema = $event"
        />
        <KpisView
          v-else-if="activePillar === 'kpis'"
          :kpis="kpis"
          :loading="loadingPillar.kpis"
          :error="errors.kpis"
        />
      </template>
    </main>
  </div>
</template>
