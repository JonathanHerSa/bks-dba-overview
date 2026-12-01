<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { openTableDataTab, openTableStructureTab } from '../services/beekeeper'
import type { TableStorageEntry } from '../types/dba'
import { formatBytes, formatNumber } from '../utils/formatters'
import { groupByKey } from '../utils/groupBy'

interface Props {
  entries: TableStorageEntry[]
  grouped?: boolean
  loading: boolean
  error: string | null
}

interface Emits {
  'select-scope': [scope: string]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const search = shallowRef('')
const sortKey = shallowRef<'totalBytes' | 'tableBytes' | 'indexBytes' | 'estimatedRows' | 'name'>('totalBytes')
const sortAsc = shallowRef(false)

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  const list = q
    ? props.entries.filter(
        (e) => e.name.toLowerCase().includes(q) || e.schema.toLowerCase().includes(q),
      )
    : props.entries

  return [...list].sort((a, b) => {
    const valA = a[sortKey.value]
    const valB = b[sortKey.value]
    const cmp =
      typeof valA === 'string' && typeof valB === 'string'
        ? valA.localeCompare(valB)
        : Number(valA) - Number(valB)
    return sortAsc.value ? cmp : -cmp
  })
})

const totals = computed(() =>
  props.entries.reduce(
    (acc, item) => {
      acc.tables += 1
      acc.rows += item.estimatedRows
      acc.tableBytes += item.tableBytes
      acc.indexBytes += item.indexBytes
      acc.totalBytes += item.totalBytes
      return acc
    },
    { tables: 0, rows: 0, tableBytes: 0, indexBytes: 0, totalBytes: 0 },
  ),
)

const maxTableTotal = computed(() =>
  props.entries.reduce((max, item) => Math.max(max, item.totalBytes), 1),
)

const groupedBuckets = computed(() => {
  if (!props.grouped) return null
  const buckets = groupByKey(filtered.value, (e) => e.schema)
  if (buckets.length <= 1) return null
  return buckets
    .map((b) => ({
      ...b,
      totalBytes: b.items.reduce((sum, item) => sum + item.totalBytes, 0),
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes)
})

function toggleSort(key: typeof sortKey.value) {
  if (sortKey.value === key) {
    sortAsc.value = !sortAsc.value
  } else {
    sortKey.value = key
    sortAsc.value = key === 'name'
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
        <div class="text-[11px]" style="color: var(--dba-muted)">Tables</div>
        <div class="mt-1 text-lg font-semibold">{{ formatNumber(totals.tables) }}</div>
      </div>
      <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
        <div class="text-[11px]" style="color: var(--dba-muted)">Total Footprint</div>
        <div class="mt-1 text-lg font-semibold">{{ formatBytes(totals.totalBytes) }}</div>
      </div>
      <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
        <div class="text-[11px]" style="color: var(--dba-muted)">Table Data</div>
        <div class="mt-1 text-lg font-semibold">{{ formatBytes(totals.tableBytes) }}</div>
      </div>
      <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
        <div class="text-[11px]" style="color: var(--dba-muted)">Index Size</div>
        <div class="mt-1 text-lg font-semibold">{{ formatBytes(totals.indexBytes) }}</div>
      </div>
    </div>

    <div class="flex items-center justify-between gap-2">
      <input
        v-model="search"
        type="search"
        placeholder="Filter by schema or table..."
        class="w-64 rounded border px-2.5 py-1 text-xs outline-none"
        style="border-color: var(--dba-border); background-color: var(--dba-surface); color: var(--dba-text)"
      />
      <span class="text-xs" style="color: var(--dba-muted)">
        {{ filtered.length }} tables
      </span>
    </div>

    <div
      v-if="props.error"
      class="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400"
    >
      {{ props.error }}
    </div>

    <div
      v-else-if="props.loading && props.entries.length === 0"
      class="py-8 text-center text-xs"
      style="color: var(--dba-muted)"
    >
      Loading storage inventory...
    </div>

    <div
      v-else
      class="overflow-x-auto rounded border"
      style="border-color: var(--dba-border); background-color: var(--dba-surface)"
    >
      <table class="w-full border-collapse text-left text-xs">
        <thead>
          <tr class="border-b" style="border-color: var(--dba-border); color: var(--dba-muted)">
            <th class="cursor-pointer px-3 py-2 font-medium" @click="toggleSort('name')">Table</th>
            <th class="cursor-pointer px-3 py-2 text-right font-medium" @click="toggleSort('estimatedRows')">Est. Rows</th>
            <th class="cursor-pointer px-3 py-2 text-right font-medium" @click="toggleSort('tableBytes')">Data</th>
            <th class="cursor-pointer px-3 py-2 text-right font-medium" @click="toggleSort('indexBytes')">Indexes</th>
            <th class="cursor-pointer px-3 py-2 text-right font-medium" @click="toggleSort('totalBytes')">Total</th>
            <th class="px-3 py-2 font-medium">Distribution</th>
            <th class="px-3 py-2 text-right font-medium">Actions</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!props.loading && filtered.length === 0">
            <td colspan="7" class="px-3 py-6 text-center" style="color: var(--dba-muted)">
              No tables found.
            </td>
          </tr>
          <template v-if="groupedBuckets">
            <template v-for="bucket in groupedBuckets" :key="bucket.key">
              <tr class="border-b" style="border-color: var(--dba-border); background-color: var(--dba-surface-alt)">
                <td colspan="4" class="px-3 py-2 font-mono text-xs font-semibold">
                  {{ bucket.key }}
                  <span class="ml-2 font-sans text-[11px] font-normal" style="color: var(--dba-muted)">
                    ({{ bucket.items.length }} tables)
                  </span>
                </td>
                <td class="px-3 py-2 text-right font-semibold tabular-nums">
                  {{ formatBytes(bucket.totalBytes) }}
                </td>
                <td colspan="2" class="px-3 py-2 text-right">
                  <button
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
                v-for="item in bucket.items"
                :key="`${item.schema}.${item.name}`"
                class="dba-row-hover border-b last:border-b-0"
                style="border-color: var(--dba-border)"
              >
                <td class="py-2 pl-6 pr-3 font-mono">{{ item.name }}</td>
                <td class="px-3 py-2 text-right tabular-nums">{{ formatNumber(item.estimatedRows) }}</td>
                <td class="px-3 py-2 text-right tabular-nums">{{ formatBytes(item.tableBytes) }}</td>
                <td class="px-3 py-2 text-right tabular-nums">{{ formatBytes(item.indexBytes) }}</td>
                <td class="px-3 py-2 text-right font-medium tabular-nums">{{ formatBytes(item.totalBytes) }}</td>
                <td class="px-3 py-2">
                  <div class="h-2 w-28 overflow-hidden rounded" style="background-color: var(--dba-track)">
                    <div
                      class="flex h-full"
                      :style="{ width: `${Math.max(2, (item.totalBytes / maxTableTotal) * 100)}%` }"
                    >
                      <div
                        class="h-full bg-amber-500/80"
                        :style="{ width: item.totalBytes > 0 ? `${(item.tableBytes / item.totalBytes) * 100}%` : '100%' }"
                        title="Table data"
                      />
                      <div
                        class="h-full bg-sky-500/80"
                        :style="{ width: item.totalBytes > 0 ? `${(item.indexBytes / item.totalBytes) * 100}%` : '0%' }"
                        title="Indexes"
                      />
                    </div>
                  </div>
                </td>
                <td class="px-3 py-2 text-right">
                  <div class="inline-flex gap-2">
                    <button
                      type="button"
                      class="cursor-pointer underline hover:opacity-80"
                      style="color: var(--dba-accent)"
                      @click="openTableDataTab(item.name, item.schema)"
                    >
                      Data
                    </button>
                    <button
                      type="button"
                      class="cursor-pointer underline hover:opacity-80"
                      style="color: var(--dba-muted)"
                      @click="openTableStructureTab(item.name, item.schema)"
                    >
                      Structure
                    </button>
                  </div>
                </td>
              </tr>
            </template>
          </template>
          <template v-else>
          <tr
            v-for="item in filtered"
            :key="`${item.schema}.${item.name}`"
            class="dba-row-hover border-b last:border-b-0"
            style="border-color: var(--dba-border)"
          >
            <td class="px-3 py-2 font-mono">
              <span style="color: var(--dba-muted)">{{ item.schema }}.</span>{{ item.name }}
            </td>
            <td class="px-3 py-2 text-right tabular-nums">{{ formatNumber(item.estimatedRows) }}</td>
            <td class="px-3 py-2 text-right tabular-nums">{{ formatBytes(item.tableBytes) }}</td>
            <td class="px-3 py-2 text-right tabular-nums">{{ formatBytes(item.indexBytes) }}</td>
            <td class="px-3 py-2 text-right font-medium tabular-nums">{{ formatBytes(item.totalBytes) }}</td>
            <td class="px-3 py-2">
              <div class="h-2 w-28 overflow-hidden rounded" style="background-color: var(--dba-track)">
                <div
                  class="flex h-full"
                  :style="{ width: `${Math.max(2, (item.totalBytes / maxTableTotal) * 100)}%` }"
                >
                  <div
                    class="h-full bg-amber-500/80"
                    :style="{ width: item.totalBytes > 0 ? `${(item.tableBytes / item.totalBytes) * 100}%` : '100%' }"
                    title="Table data"
                  />
                  <div
                    class="h-full bg-sky-500/80"
                    :style="{ width: item.totalBytes > 0 ? `${(item.indexBytes / item.totalBytes) * 100}%` : '0%' }"
                    title="Indexes"
                  />
                </div>
              </div>
            </td>
            <td class="px-3 py-2 text-right">
              <div class="inline-flex gap-2">
                <button
                  type="button"
                  class="cursor-pointer underline hover:opacity-80"
                  style="color: var(--dba-accent)"
                  @click="openTableDataTab(item.name, item.schema)"
                >
                  Data
                </button>
                <button
                  type="button"
                  class="cursor-pointer underline hover:opacity-80"
                  style="color: var(--dba-muted)"
                  @click="openTableStructureTab(item.name, item.schema)"
                >
                  Structure
                </button>
              </div>
            </td>
          </tr>
          </template>
        </tbody>
      </table>
    </div>
  </div>
</template>
