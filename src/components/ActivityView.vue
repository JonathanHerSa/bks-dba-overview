<script setup lang="ts">
import { computed } from 'vue'
import type { ActivitySession, EngineCapabilities } from '../types/dba'
import { computeBlockingTree } from '../utils/blockingTree'
import { formatDurationMs, truncateSql } from '../utils/formatters'
import { groupByKey } from '../utils/groupBy'

interface Props {
  sessions: ActivitySession[]
  grouped?: boolean
  capabilities: EngineCapabilities | null
  isReadOnly: boolean
  loading: boolean
  error: string | null
}

interface Emits {
  action: [action: 'cancel' | 'terminate', session: ActivitySession]
  'select-scope': [scope: string]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const tree = computed(() => computeBlockingTree(props.sessions))

const groupedNodes = computed(() => {
  if (!props.grouped) return null
  const buckets = groupByKey(tree.value.nodes, (n) => n.session.database || '(no database)')
  return buckets.length > 1 ? buckets : null
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <div
      v-if="props.capabilities && !props.capabilities.activity"
      class="rounded border p-4 text-xs"
      style="border-color: var(--dba-border); background-color: var(--dba-surface); color: var(--dba-muted)"
    >
      Live session and lock inspection is not supported for this database engine.
    </div>

    <template v-else>
      <div class="flex flex-wrap items-center justify-between gap-2 text-xs" style="color: var(--dba-muted)">
        <div>
          Active sessions: <strong>{{ props.sessions.length }}</strong>
          <span v-if="tree.blockedCount > 0" class="ml-2 text-red-400">
            · {{ tree.blockedCount }} blocked ({{ tree.rootBlockerPids.size }} root blocker(s))
          </span>
        </div>
      </div>

      <div
        v-if="props.error"
        class="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400"
      >
        {{ props.error }}
      </div>

      <div
        v-else-if="props.loading && props.sessions.length === 0"
        class="py-8 text-center text-xs"
        style="color: var(--dba-muted)"
      >
        Loading live sessions...
      </div>

      <div
        v-else
        class="overflow-x-auto rounded border"
        style="border-color: var(--dba-border); background-color: var(--dba-surface)"
      >
        <table class="w-full border-collapse text-left text-xs">
          <thead>
            <tr class="border-b" style="border-color: var(--dba-border); color: var(--dba-muted)">
              <th class="px-3 py-2 font-medium">PID</th>
              <th class="px-3 py-2 font-medium">User / DB</th>
              <th class="px-3 py-2 font-medium">State</th>
              <th class="px-3 py-2 text-right font-medium">Duration</th>
              <th class="px-3 py-2 font-medium">Locks</th>
              <th class="px-3 py-2 font-medium">Query</th>
              <th class="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="!props.loading && tree.nodes.length === 0">
              <td colspan="7" class="px-3 py-6 text-center" style="color: var(--dba-muted)">
                No other active sessions found.
              </td>
            </tr>
            <template v-if="groupedNodes">
              <template v-for="bucket in groupedNodes" :key="bucket.key">
                <tr class="border-b" style="border-color: var(--dba-border); background-color: rgba(255,255,255,0.03)">
                  <td colspan="6" class="px-3 py-1.5 font-mono text-xs font-semibold">
                    {{ bucket.key }}
                    <span class="ml-2 font-sans text-[11px] font-normal" style="color: var(--dba-muted)">
                      ({{ bucket.items.length }} sessions)
                    </span>
                  </td>
                  <td class="px-3 py-1.5 text-right">
                    <button
                      v-if="bucket.key !== '(no database)'"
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
                  v-for="node in bucket.items"
                  :key="node.session.pid"
                  class="border-b last:border-b-0 hover:bg-white/5"
                  style="border-color: var(--dba-border)"
                >
                  <td class="px-3 py-2 font-mono">
                    <span :style="{ paddingLeft: `${node.depth * 12}px` }">
                      {{ node.session.pid }}
                    </span>
                  </td>
                  <td class="px-3 py-2">
                    <div>{{ node.session.user || '—' }}</div>
                    <div class="text-[11px]" style="color: var(--dba-muted)">{{ node.session.database }}</div>
                  </td>
                  <td class="px-3 py-2">
                    <span>{{ node.session.state }}</span>
                    <div v-if="node.session.waitEvent" class="text-[11px]" style="color: var(--dba-muted)">
                      {{ node.session.waitEvent }}
                    </div>
                  </td>
                  <td class="px-3 py-2 text-right tabular-nums">
                    {{ formatDurationMs(node.session.durationMs) }}
                  </td>
                  <td class="px-3 py-2 font-mono text-[11px]">
                    <span
                      v-if="node.isRootBlocker"
                      class="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-400"
                    >
                      Blocking {{ node.blockedPids.length }}
                    </span>
                    <span
                      v-else-if="node.session.blockedBy"
                      class="rounded bg-red-500/20 px-1.5 py-0.5 text-red-400"
                    >
                      Wait: {{ node.session.blockedBy }}
                    </span>
                    <span v-else style="color: var(--dba-muted)">—</span>
                  </td>
                  <td class="max-w-md px-3 py-2">
                    <pre class="truncate font-mono text-[11px]" :title="node.session.query">
                      {{ truncateSql(node.session.query || '—', 100) }}
                    </pre>
                  </td>
                  <td class="px-3 py-2 text-right">
                    <div v-if="!props.isReadOnly" class="inline-flex gap-2">
                      <button
                        v-if="props.capabilities?.cancelQuery"
                        type="button"
                        class="cursor-pointer text-amber-400 underline hover:opacity-80"
                        @click="emit('action', 'cancel', node.session)"
                      >
                        Cancel
                      </button>
                      <button
                        v-if="props.capabilities?.terminateSession"
                        type="button"
                        class="cursor-pointer text-red-400 underline hover:opacity-80"
                        @click="emit('action', 'terminate', node.session)"
                      >
                        Kill
                      </button>
                    </div>
                    <span v-else style="color: var(--dba-muted)">Read-only</span>
                  </td>
                </tr>
              </template>
            </template>
            <template v-else>
            <tr
              v-for="node in tree.nodes"
              :key="node.session.pid"
              class="border-b last:border-b-0 hover:bg-white/5"
              style="border-color: var(--dba-border)"
            >
              <td class="px-3 py-2 font-mono">
                <span :style="{ paddingLeft: `${node.depth * 12}px` }">
                  {{ node.session.pid }}
                </span>
              </td>
              <td class="px-3 py-2">
                <div>{{ node.session.user || '—' }}</div>
                <div class="text-[11px]" style="color: var(--dba-muted)">{{ node.session.database }}</div>
              </td>
              <td class="px-3 py-2">
                <span>{{ node.session.state }}</span>
                <div v-if="node.session.waitEvent" class="text-[11px]" style="color: var(--dba-muted)">
                  {{ node.session.waitEvent }}
                </div>
              </td>
              <td class="px-3 py-2 text-right tabular-nums">
                {{ formatDurationMs(node.session.durationMs) }}
              </td>
              <td class="px-3 py-2 font-mono text-[11px]">
                <span
                  v-if="node.isRootBlocker"
                  class="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-400"
                >
                  Blocking {{ node.blockedPids.length }}
                </span>
                <span
                  v-else-if="node.session.blockedBy"
                  class="rounded bg-red-500/20 px-1.5 py-0.5 text-red-400"
                >
                  Wait: {{ node.session.blockedBy }}
                </span>
                <span v-else style="color: var(--dba-muted)">—</span>
              </td>
              <td class="max-w-md px-3 py-2">
                <pre class="truncate font-mono text-[11px]" :title="node.session.query">
                  {{ truncateSql(node.session.query || '—', 100) }}
                </pre>
              </td>
              <td class="px-3 py-2 text-right">
                <div v-if="!props.isReadOnly" class="inline-flex gap-2">
                  <button
                    v-if="props.capabilities?.cancelQuery"
                    type="button"
                    class="cursor-pointer text-amber-400 underline hover:opacity-80"
                    @click="emit('action', 'cancel', node.session)"
                  >
                    Cancel
                  </button>
                  <button
                    v-if="props.capabilities?.terminateSession"
                    type="button"
                    class="cursor-pointer text-red-400 underline hover:opacity-80"
                    @click="emit('action', 'terminate', node.session)"
                  >
                    Kill
                  </button>
                </div>
                <span v-else style="color: var(--dba-muted)">Read-only</span>
              </td>
            </tr>
            </template>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>
