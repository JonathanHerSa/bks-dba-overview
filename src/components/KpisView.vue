<script setup lang="ts">
import { computed } from 'vue'
import type { ServerKpis } from '../types/dba'
import { formatUptime } from '../utils/formatters'

interface Props {
  kpis: ServerKpis | null
  loading: boolean
  error: string | null
}

const props = defineProps<Props>()

const connectionPct = computed(() => {
  if (!props.kpis?.activeConnections || !props.kpis?.maxConnections) return null
  return Math.min(
    100,
    Math.round((props.kpis.activeConnections / props.kpis.maxConnections) * 100),
  )
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <div
      v-if="props.error"
      class="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400"
    >
      {{ props.error }}
    </div>

    <div
      v-else-if="props.loading && !props.kpis"
      class="py-8 text-center text-xs"
      style="color: var(--dba-muted)"
    >
      Loading server KPIs...
    </div>

    <template v-else-if="props.kpis">
      <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
        <div class="text-[11px]" style="color: var(--dba-muted)">Engine & Version</div>
        <div class="mt-1 font-mono text-xs">
          {{ props.kpis.engine }} — {{ props.kpis.version }}
        </div>
      </div>

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
          <div class="text-[11px]" style="color: var(--dba-muted)">Uptime</div>
          <div class="mt-1 text-lg font-semibold">{{ formatUptime(props.kpis.uptimeSeconds) }}</div>
        </div>

        <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
          <div class="text-[11px]" style="color: var(--dba-muted)">Connections</div>
          <div class="mt-1 text-lg font-semibold">
            {{ props.kpis.activeConnections ?? 'N/A' }}
            <span v-if="props.kpis.maxConnections" class="text-xs font-normal" style="color: var(--dba-muted)">
              / {{ props.kpis.maxConnections }} ({{ connectionPct }}%)
            </span>
          </div>
          <div v-if="connectionPct !== null" class="mt-2 h-1.5 w-full overflow-hidden rounded" style="background-color: var(--dba-track)">
            <div
              class="h-full"
              :class="connectionPct >= 85 ? 'bg-red-500' : connectionPct >= 65 ? 'bg-amber-500' : 'bg-emerald-500'"
              :style="{ width: `${connectionPct}%` }"
            />
          </div>
        </div>

        <div class="rounded border p-3" style="border-color: var(--dba-border); background-color: var(--dba-surface)">
          <div class="text-[11px]" style="color: var(--dba-muted)">Buffer / Cache Hit Ratio</div>
          <div class="mt-1 text-lg font-semibold">
            {{ props.kpis.cacheHitRatio !== null ? `${props.kpis.cacheHitRatio}%` : 'N/A' }}
          </div>
        </div>
      </div>

      <div
        v-if="props.kpis.extra && props.kpis.extra.length > 0"
        class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
      >
        <div
          v-for="item in props.kpis.extra"
          :key="item.label"
          class="rounded border p-3"
          style="border-color: var(--dba-border); background-color: var(--dba-surface)"
        >
          <div class="text-[11px]" style="color: var(--dba-muted)">{{ item.label }}</div>
          <div class="mt-1 text-sm font-semibold tabular-nums">{{ item.value }}</div>
        </div>
      </div>
    </template>
  </div>
</template>
