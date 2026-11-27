<script setup lang="ts">
import type { DbaPillar } from '../types/dba'

interface Props {
  activePillar: DbaPillar
  tableCount: number
  healthCriticalCount: number
  healthTotalCount: number
  blockedCount: number
  activityCount: number
  topQueriesCount: number
}

interface Emits {
  'update:activePillar': [value: DbaPillar]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const pillars: { id: DbaPillar; label: string }[] = [
  { id: 'storage', label: 'Tables & Storage' },
  { id: 'health', label: 'Schema & Index Health' },
  { id: 'activity', label: 'Activity & Locks' },
  { id: 'queries', label: 'Top Queries' },
  { id: 'kpis', label: 'Server KPIs' },
]
</script>

<template>
  <nav
    class="flex flex-wrap gap-1 border-b px-4"
    style="border-color: var(--dba-border); background-color: var(--dba-surface)"
  >
    <button
      v-for="pillar in pillars"
      :key="pillar.id"
      type="button"
      class="flex cursor-pointer items-center gap-2 border-b-2 px-3 py-2 text-xs font-medium transition-colors"
      :style="{
        borderColor: props.activePillar === pillar.id ? 'var(--dba-accent)' : 'transparent',
        color: props.activePillar === pillar.id ? 'var(--dba-text)' : 'var(--dba-muted)',
      }"
      @click="emit('update:activePillar', pillar.id)"
    >
      <span>{{ pillar.label }}</span>

      <span
        v-if="pillar.id === 'storage' && props.tableCount > 0"
        class="rounded px-1.5 py-0.5 text-[10px]"
        style="background-color: var(--dba-bg); color: var(--dba-muted)"
      >
        {{ props.tableCount }}
      </span>

      <span
        v-else-if="pillar.id === 'health' && props.healthTotalCount > 0"
        class="rounded px-1.5 py-0.5 text-[10px] font-semibold"
        :class="props.healthCriticalCount > 0 ? 'bg-red-500/20 text-red-400' : 'bg-amber-500/20 text-amber-400'"
      >
        {{ props.healthTotalCount }}
      </span>

      <span
        v-else-if="pillar.id === 'activity' && props.activityCount > 0"
        class="rounded px-1.5 py-0.5 text-[10px] font-semibold"
        :class="props.blockedCount > 0 ? 'bg-red-500/20 text-red-400' : 'bg-emerald-500/15 text-emerald-400'"
      >
        {{ props.activityCount }}
      </span>

      <span
        v-else-if="pillar.id === 'queries' && props.topQueriesCount > 0"
        class="rounded px-1.5 py-0.5 text-[10px]"
        style="background-color: var(--dba-bg); color: var(--dba-muted)"
      >
        {{ props.topQueriesCount }}
      </span>
    </button>
  </nav>
</template>
