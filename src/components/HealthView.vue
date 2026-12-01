<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { copyToClipboard, openQueryTab, openTableStructureTab } from '../services/beekeeper'
import type { HealthFinding, HealthSeverity } from '../types/dba'
import { groupByKey } from '../utils/groupBy'

interface Props {
  findings: HealthFinding[]
  grouped?: boolean
  loading: boolean
  error: string | null
}

interface Emits {
  'select-scope': [scope: string]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const severityFilter = shallowRef<'all' | HealthSeverity>('all')

const counts = computed(() =>
  props.findings.reduce(
    (acc, f) => {
      acc[f.severity] += 1
      return acc
    },
    { critical: 0, warning: 0, info: 0 },
  ),
)

const filtered = computed(() => {
  if (severityFilter.value === 'all') return props.findings
  return props.findings.filter((f) => f.severity === severityFilter.value)
})

const groupedBuckets = computed(() => {
  if (!props.grouped) return null
  const buckets = groupByKey(filtered.value, (f) => f.schema)
  return buckets.length > 1 ? buckets : null
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <button
        type="button"
        class="cursor-pointer rounded border px-2.5 py-1"
        :style="{
          borderColor: severityFilter === 'all' ? 'var(--dba-accent)' : 'var(--dba-border)',
          backgroundColor: 'var(--dba-surface)',
        }"
        @click="severityFilter = 'all'"
      >
        All ({{ props.findings.length }})
      </button>
      <button
        type="button"
        class="cursor-pointer rounded border px-2.5 py-1 text-red-400"
        :style="{
          borderColor: severityFilter === 'critical' ? '#f87171' : 'var(--dba-border)',
          backgroundColor: 'var(--dba-surface)',
        }"
        @click="severityFilter = 'critical'"
      >
        Critical ({{ counts.critical }})
      </button>
      <button
        type="button"
        class="cursor-pointer rounded border px-2.5 py-1 text-amber-400"
        :style="{
          borderColor: severityFilter === 'warning' ? '#fbbf24' : 'var(--dba-border)',
          backgroundColor: 'var(--dba-surface)',
        }"
        @click="severityFilter = 'warning'"
      >
        Warning ({{ counts.warning }})
      </button>
      <button
        type="button"
        class="cursor-pointer rounded border px-2.5 py-1 text-sky-400"
        :style="{
          borderColor: severityFilter === 'info' ? '#38bdf8' : 'var(--dba-border)',
          backgroundColor: 'var(--dba-surface)',
        }"
        @click="severityFilter = 'info'"
      >
        Info ({{ counts.info }})
      </button>
    </div>

    <div
      v-if="props.error"
      class="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400"
    >
      {{ props.error }}
    </div>

    <div
      v-else-if="props.loading && props.findings.length === 0"
      class="py-8 text-center text-xs"
      style="color: var(--dba-muted)"
    >
      Scanning schema & index health...
    </div>

    <div
      v-else-if="filtered.length === 0"
      class="rounded border p-6 text-center text-xs"
      style="border-color: var(--dba-border); background-color: var(--dba-surface); color: var(--dba-muted)"
    >
      No health issues detected for the current scope.
    </div>

    <div v-else-if="groupedBuckets" class="flex flex-col gap-4">
      <section v-for="bucket in groupedBuckets" :key="bucket.key" class="flex flex-col gap-2">
        <div
          class="flex items-center justify-between rounded border px-3 py-1.5 text-xs"
          style="border-color: var(--dba-border); background-color: var(--dba-surface)"
        >
          <div class="flex items-center gap-2">
            <span class="font-mono font-semibold">{{ bucket.key }}</span>
            <span style="color: var(--dba-muted)">({{ bucket.items.length }} issues)</span>
          </div>
          <button
            type="button"
            class="cursor-pointer text-[11px] underline hover:opacity-80"
            style="color: var(--dba-accent)"
            @click="emit('select-scope', bucket.key)"
          >
            Focus DB
          </button>
        </div>
        <div
          v-for="finding in bucket.items"
          :key="finding.id"
          class="rounded border p-3"
          style="border-color: var(--dba-border); background-color: var(--dba-surface)"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <span
                class="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                :class="{
                  'bg-red-500/20 text-red-400': finding.severity === 'critical',
                  'bg-amber-500/20 text-amber-400': finding.severity === 'warning',
                  'bg-sky-500/20 text-sky-400': finding.severity === 'info',
                }"
              >
                {{ finding.severity }}
              </span>
              <span class="text-xs font-medium">{{ finding.title }}</span>
              <span class="font-mono text-[11px]" style="color: var(--dba-muted)">
                {{ finding.table }}
              </span>
            </div>
            <div class="flex items-center gap-2 text-xs">
              <button
                v-if="finding.table && finding.category !== 'xid-wraparound' && finding.category !== 'idle-in-tx'"
                type="button"
                class="cursor-pointer underline hover:opacity-80"
                style="color: var(--dba-muted)"
                @click="openTableStructureTab(finding.table, finding.schema)"
              >
                Structure
              </button>
              <template v-if="finding.recommendationSql">
                <button
                  type="button"
                  class="cursor-pointer underline hover:opacity-80"
                  style="color: var(--dba-muted)"
                  @click="copyToClipboard(finding.recommendationSql)"
                >
                  Copy SQL
                </button>
                <button
                  type="button"
                  class="cursor-pointer underline hover:opacity-80"
                  style="color: var(--dba-accent)"
                  @click="openQueryTab(finding.recommendationSql)"
                >
                  Open in Query Tab
                </button>
              </template>
            </div>
          </div>
          <p class="mt-1.5 text-xs" style="color: var(--dba-muted)">{{ finding.detail }}</p>
          <pre
            v-if="finding.recommendationSql"
            class="mt-2 overflow-x-auto rounded border px-2.5 py-1.5 font-mono text-[11px]"
            style="border-color: var(--dba-border); background-color: var(--dba-bg)"
          >{{ finding.recommendationSql }}</pre>
        </div>
      </section>
    </div>

    <div v-else class="flex flex-col gap-2">
      <div
        v-for="finding in filtered"
        :key="finding.id"
        class="rounded border p-3"
        style="border-color: var(--dba-border); background-color: var(--dba-surface)"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span
              class="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
              :class="{
                'bg-red-500/20 text-red-400': finding.severity === 'critical',
                'bg-amber-500/20 text-amber-400': finding.severity === 'warning',
                'bg-sky-500/20 text-sky-400': finding.severity === 'info',
              }"
            >
              {{ finding.severity }}
            </span>
            <span class="text-xs font-medium">{{ finding.title }}</span>
            <span class="font-mono text-[11px]" style="color: var(--dba-muted)">
              {{ finding.schema }}.{{ finding.table }}
            </span>
          </div>

          <div class="flex items-center gap-2 text-xs">
            <button
              v-if="finding.table && finding.category !== 'xid-wraparound' && finding.category !== 'idle-in-tx'"
              type="button"
              class="cursor-pointer underline hover:opacity-80"
              style="color: var(--dba-muted)"
              @click="openTableStructureTab(finding.table, finding.schema)"
            >
              Structure
            </button>
            <template v-if="finding.recommendationSql">
              <button
                type="button"
                class="cursor-pointer underline hover:opacity-80"
                style="color: var(--dba-muted)"
                @click="copyToClipboard(finding.recommendationSql)"
              >
                Copy SQL
              </button>
              <button
                type="button"
                class="cursor-pointer underline hover:opacity-80"
                style="color: var(--dba-accent)"
                @click="openQueryTab(finding.recommendationSql)"
              >
                Open in Query Tab
              </button>
            </template>
          </div>
        </div>

        <p class="mt-1.5 text-xs" style="color: var(--dba-muted)">
          {{ finding.detail }}
        </p>

        <pre
          v-if="finding.recommendationSql"
          class="mt-2 overflow-x-auto rounded border px-2.5 py-1.5 font-mono text-[11px]"
          style="border-color: var(--dba-border); background-color: var(--dba-bg)"
        >{{ finding.recommendationSql }}</pre>
      </div>
    </div>
  </div>
</template>
