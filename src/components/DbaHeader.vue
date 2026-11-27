<script setup lang="ts">
import type { RefreshIntervalSec } from '../composables/useAutoRefresh'
import type { ConnectionInfo } from '../services/beekeeper'
import SearchableSelect from './SearchableSelect.vue'

interface Props {
  connection: ConnectionInfo | null
  schemas: string[]
  selectedSchema: string
  autoRefreshSec: RefreshIntervalSec
  isLoading: boolean
  isReadOnly: boolean
  lastUpdatedAt: string | null
}

interface Emits {
  'update:selectedSchema': [value: string]
  'update:autoRefreshSec': [value: RefreshIntervalSec]
  refresh: []
  exportCsv: []
  exportJson: []
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()
</script>

<template>
  <header
    class="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2.5"
    style="border-color: var(--dba-border); background-color: var(--dba-surface)"
  >
    <div class="flex flex-wrap items-center gap-2.5">
      <h1 class="text-sm font-semibold tracking-tight">DBA Overview</h1>
      <span
        v-if="props.connection"
        class="rounded border px-2 py-0.5 text-xs"
        style="border-color: var(--dba-border); color: var(--dba-muted)"
      >
        {{
          (props.connection.databaseType === 'mysql' || props.connection.databaseType === 'mariadb')
            ? [props.connection.connectionName, props.connection.databaseType].filter(Boolean).join(' · ')
            : [props.connection.connectionName, props.connection.databaseType, props.connection.databaseName].filter(Boolean).join(' · ')
        }}
      </span>
      <span
        v-if="props.isReadOnly"
        class="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-400"
      >
        Read-Only
      </span>
      <span
        v-if="props.lastUpdatedAt"
        class="text-[11px]"
        style="color: var(--dba-muted)"
      >
        Updated {{ props.lastUpdatedAt }}
      </span>
    </div>

    <div class="flex flex-wrap items-center gap-2 text-xs">
      <div v-if="props.schemas.length > 0" class="flex items-center gap-1.5">
        <span style="color: var(--dba-muted)">
          {{ props.connection?.databaseType === 'mysql' || props.connection?.databaseType === 'mariadb' ? 'Database' : 'Schema' }}
        </span>
        <SearchableSelect
          :model-value="props.selectedSchema"
          :options="props.schemas"
          :all-label="props.connection?.databaseType === 'mysql' || props.connection?.databaseType === 'mariadb' ? 'All databases (Connection)' : 'All schemas'"
          :placeholder="props.connection?.databaseType === 'mysql' || props.connection?.databaseType === 'mariadb' ? 'Search database...' : 'Search schema...'"
          @update:model-value="emit('update:selectedSchema', $event)"
        />
      </div>

      <div class="flex items-center gap-1.5">
        <label for="refresh-select" style="color: var(--dba-muted)">Auto</label>
        <select
          id="refresh-select"
          :value="props.autoRefreshSec"
          class="rounded border px-2 py-1 text-xs"
          style="border-color: var(--dba-border); background-color: var(--dba-bg); color: var(--dba-text)"
          @change="emit('update:autoRefreshSec', Number(($event.target as HTMLSelectElement).value) as RefreshIntervalSec)"
        >
          <option :value="0">Off</option>
          <option :value="5">5s</option>
          <option :value="10">10s</option>
          <option :value="30">30s</option>
        </select>
      </div>

      <button
        type="button"
        class="inline-flex cursor-pointer items-center justify-center rounded border px-2 py-1 text-xs transition-opacity hover:opacity-85 disabled:cursor-wait disabled:opacity-70"
        style="border-color: var(--dba-border); background-color: var(--dba-bg); color: var(--dba-text)"
        :disabled="props.isLoading"
        :aria-busy="props.isLoading"
        aria-label="Refresh"
        title="Refresh active view"
        @click="emit('refresh')"
      >
        <svg
          class="h-3.5 w-3.5 shrink-0"
          :class="{ 'animate-spin': props.isLoading }"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M21 12a9 9 0 1 1-2.64-6.36" />
          <polyline points="21 3 21 9 15 9" />
        </svg>
      </button>

      <button
        type="button"
        class="cursor-pointer rounded border px-2 py-1 text-xs transition-opacity hover:opacity-85"
        style="border-color: var(--dba-border); color: var(--dba-muted)"
        title="Export active view to CSV"
        @click="emit('exportCsv')"
      >
        CSV
      </button>

      <button
        type="button"
        class="cursor-pointer rounded border px-2 py-1 text-xs transition-opacity hover:opacity-85"
        style="border-color: var(--dba-border); color: var(--dba-muted)"
        title="Export full snapshot to JSON"
        @click="emit('exportJson')"
      >
        JSON
      </button>
    </div>
  </header>
</template>
