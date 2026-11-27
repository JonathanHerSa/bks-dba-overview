<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { copyToClipboard, openQueryTab } from '../services/beekeeper'
import { formatDurationMs, formatNumber, truncateSql } from '../utils/formatters'
import { groupByKey } from '../utils/groupBy'
import { buildExplainSql } from '../utils/sqlSafety'
import type { EngineCapabilities, SupportedEngine, TopQueriesResult } from '../types/dba'

interface Props {
  result: TopQueriesResult
  grouped?: boolean
  engine: SupportedEngine
  capabilities: EngineCapabilities | null
  loading: boolean
  error: string | null
}

interface Emits {
  'select-scope': [scope: string]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const search = shallowRef('')

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return props.result.entries
  return props.result.entries.filter((e) => e.query.toLowerCase().includes(q))
})

const groupedBuckets = computed(() => {
  if (!props.grouped) return null
  const buckets = groupByKey(filtered.value, (e) => e.schema || '(global)')
  return buckets.length > 1 ? buckets : null
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <div v-if="props.error" class="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
      {{ props.error }}
    </div>

    <div v-if="props.loading && props.result.entries.length === 0" class="py-8 text-center text-xs" style="color: var(--dba-muted)">
      Fetching top queries...
    </div>

    <div
      v-else-if="!props.result.available"
      class="rounded border p-6 text-xs"
      style="border-color: var(--dba-border); background-color: var(--dba-surface)"
    >
      <p style="color: var(--dba-muted)">
        {{ props.result.unavailableReason || 'Query statistics are not available for this connection.' }}
      </p>
      <div
        v-if="props.result.setupHintSql"
        class="mt-3 flex items-center justify-between gap-2 rounded border p-2"
        style="border-color: var(--dba-border); background-color: var(--dba-bg)"
      >
        <code class="font-mono text-[11px]">{{ props.result.setupHintSql }}</code>
        <button
          type="button"
          class="cursor-pointer rounded border px-2 py-0.5 text-[11px]"
          style="border-color: var(--dba-accent); color: var(--dba-accent)"
          @click="openQueryTab(props.result.setupHintSql)"
        >
          Open in Editor
        </button>
      </div>
    </div>

    <template v-else>
      <div class="flex items-center justify-between gap-3">
        <input
          v-model="search"
          type="search"
          placeholder="Filter by SQL text..."
          class="w-full max-w-sm rounded border px-2.5 py-1.5 text-xs outline-none"
          style="border-color: var(--dba-border); background-color: var(--dba-surface); color: var(--dba-text)"
        />
        <span class="text-xs" style="color: var(--dba-muted)">
          {{ filtered.length }} statements ordered by total time
        </span>
      </div>

      <div class="overflow-x-auto rounded border" style="border-color: var(--dba-border)">
        <table class="w-full border-collapse text-left text-xs">
          <thead style="background-color: var(--dba-surface); color: var(--dba-muted)">
            <tr class="border-b" style="border-color: var(--dba-border)">
              <th class="px-3 py-2 font-medium">SQL Statement</th>
              <th class="px-3 py-2 text-right font-medium">Calls</th>
              <th class="px-3 py-2 text-right font-medium">Total Time</th>
              <th class="px-3 py-2 text-right font-medium">Mean Time</th>
              <th class="px-3 py-2 text-right font-medium">Rows</th>
              <th class="px-3 py-2 text-right font-medium">I/O / Detail</th>
              <th class="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!props.loading && filtered.length === 0">
              <td colspan="7" class="px-3 py-6 text-center" style="color: var(--dba-muted)">
                No statement digest entries recorded for the current filter/database.
              </td>
            </tr>
            <template v-if="groupedBuckets">
              <template v-for="bucket in groupedBuckets" :key="bucket.key">
                <tr class="border-b" style="border-color: var(--dba-border); background-color: rgba(255,255,255,0.03)">
                  <td colspan="6" class="px-3 py-1.5 font-mono text-xs font-semibold">
                    {{ bucket.key }}
                    <span class="ml-2 font-sans text-[11px] font-normal" style="color: var(--dba-muted)">
                      ({{ bucket.items.length }} statements)
                    </span>
                  </td>
                  <td class="px-3 py-1.5 text-right">
                    <button
                      v-if="bucket.key !== '(global)'"
                      type="button"
                      class="cursor-pointer text-[11px] underline hover:opacity-80"
                      style="color: var(--dba-accent)"
                      @click="emit('select-scope', bucket.key)"
                    >
                      Focus DB
                    </button>
                  </td>
                </tr>
                <tr
                  v-for="entry in bucket.items"
                  :key="entry.queryId"
                  class="border-b transition-colors hover:bg-white/[0.03]"
                  style="border-color: var(--dba-border)"
                >
                  <td class="max-w-md px-3 py-2 font-mono text-[11px]" :title="entry.query">
                    {{ truncateSql(entry.query, 100) }}
                  </td>
                  <td class="px-3 py-2 text-right font-mono">{{ formatNumber(entry.calls) }}</td>
                  <td class="px-3 py-2 text-right font-mono font-semibold">{{ formatDurationMs(entry.totalTimeMs) }}</td>
                  <td class="px-3 py-2 text-right font-mono">{{ formatDurationMs(entry.meanTimeMs) }}</td>
                  <td class="px-3 py-2 text-right font-mono">{{ formatNumber(entry.rows) }}</td>
                  <td class="px-3 py-2 text-right font-mono text-[11px]" style="color: var(--dba-muted)">
                    {{ entry.extraMetricValue ?? '—' }}
                  </td>
                  <td class="px-3 py-2 text-right">
                    <div class="inline-flex gap-1.5">
                      <button
                        type="button"
                        class="cursor-pointer rounded border px-2 py-0.5 text-[11px] hover:opacity-80"
                        style="border-color: var(--dba-border); color: var(--dba-muted)"
                        @click="copyToClipboard(entry.query)"
                      >
                        Copy
                      </button>
                      <button
                        v-if="props.capabilities?.explain"
                        type="button"
                        class="cursor-pointer rounded border px-2 py-0.5 text-[11px] hover:opacity-80"
                        style="border-color: var(--dba-accent); color: var(--dba-accent)"
                        @click="openQueryTab(buildExplainSql(props.engine, entry.query))"
                      >
                        Explain
                      </button>
                    </div>
                  </td>
                </tr>
              </template>
            </template>
            <template v-else>
            <tr
              v-for="entry in filtered"
              :key="entry.queryId"
              class="border-b transition-colors hover:bg-white/[0.03]"
              style="border-color: var(--dba-border)"
            >
              <td class="max-w-md px-3 py-2 font-mono text-[11px]" :title="entry.query">
                {{ truncateSql(entry.query, 100) }}
              </td>
              <td class="px-3 py-2 text-right font-mono">{{ formatNumber(entry.calls) }}</td>
              <td class="px-3 py-2 text-right font-mono font-semibold">{{ formatDurationMs(entry.totalTimeMs) }}</td>
              <td class="px-3 py-2 text-right font-mono">{{ formatDurationMs(entry.meanTimeMs) }}</td>
              <td class="px-3 py-2 text-right font-mono">{{ formatNumber(entry.rows) }}</td>
              <td class="px-3 py-2 text-right font-mono text-[11px]" style="color: var(--dba-muted)">
                {{ entry.extraMetricValue ?? '—' }}
              </td>
              <td class="px-3 py-2 text-right">
                <div class="inline-flex gap-1.5">
                  <button
                    type="button"
                    class="cursor-pointer rounded border px-2 py-0.5 text-[11px] hover:opacity-80"
                    style="border-color: var(--dba-border); color: var(--dba-muted)"
                    @click="copyToClipboard(entry.query)"
                  >
                    Copy
                  </button>
                  <button
                    v-if="props.capabilities?.explain"
                    type="button"
                    class="cursor-pointer rounded border px-2 py-0.5 text-[11px] hover:opacity-80"
                    style="border-color: var(--dba-accent); color: var(--dba-accent)"
                    @click="openQueryTab(buildExplainSql(props.engine, entry.query))"
                  >
                    Explain
                  </button>
                </div>
              </td>
            </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
