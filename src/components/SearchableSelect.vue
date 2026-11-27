<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, shallowRef } from 'vue'

interface Props {
  modelValue: string
  options: string[]
  allLabel: string
  placeholder?: string
}

interface Emits {
  'update:modelValue': [value: string]
}

const props = defineProps<Props>()
const emit = defineEmits<Emits>()

const open = shallowRef(false)
const query = shallowRef('')
const rootEl = shallowRef<HTMLElement | null>(null)
const inputEl = shallowRef<HTMLInputElement | null>(null)

const displayLabel = computed(() => props.modelValue || props.allLabel)

const filteredOptions = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.options
  return props.options.filter((opt) => opt.toLowerCase().includes(q))
})

async function toggleOpen() {
  open.value = !open.value
  if (open.value) {
    query.value = ''
    await nextTick()
    inputEl.value?.focus()
  }
}

function selectValue(val: string) {
  emit('update:modelValue', val)
  open.value = false
  query.value = ''
}

function handleOutsideClick(event: MouseEvent) {
  if (open.value && rootEl.value && !rootEl.value.contains(event.target as Node)) {
    open.value = false
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) {
    open.value = false
  }
}

onMounted(() => {
  document.addEventListener('mousedown', handleOutsideClick)
  document.addEventListener('keydown', handleKeydown)
})

onUnmounted(() => {
  document.removeEventListener('mousedown', handleOutsideClick)
  document.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <div ref="rootEl" class="relative">
    <button
      type="button"
      class="inline-flex min-w-44 max-w-64 cursor-pointer items-center justify-between gap-2 rounded border px-2.5 py-1 text-left text-xs"
      style="border-color: var(--dba-border); background-color: var(--dba-bg); color: var(--dba-text)"
      :aria-expanded="open"
      @click="toggleOpen"
    >
      <span class="truncate">{{ displayLabel }}</span>
      <svg
        class="h-3 w-3 shrink-0 transition-transform"
        :class="{ 'rotate-180': open }"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <polyline points="6 9 12 15 18 9" />
      </svg>
    </button>

    <div
      v-if="open"
      class="absolute right-0 z-50 mt-1 w-64 rounded border shadow-lg"
      style="border-color: var(--dba-border); background-color: var(--dba-surface); color: var(--dba-text)"
    >
      <div class="border-b p-1.5" style="border-color: var(--dba-border)">
        <input
          ref="inputEl"
          v-model="query"
          type="search"
          :placeholder="props.placeholder ?? 'Search...'"
          class="w-full rounded border px-2 py-1 text-xs outline-none"
          style="border-color: var(--dba-border); background-color: var(--dba-bg); color: var(--dba-text)"
        />
      </div>

      <div class="max-h-60 overflow-y-auto py-1 text-xs">
        <button
          v-if="!query.trim() || props.allLabel.toLowerCase().includes(query.trim().toLowerCase())"
          type="button"
          class="flex w-full cursor-pointer items-center justify-between px-2.5 py-1.5 text-left hover:bg-white/10"
          :style="props.modelValue === '' ? { color: 'var(--dba-accent)', fontWeight: 600 } : undefined"
          @click="selectValue('')"
        >
          <span class="truncate">{{ props.allLabel }}</span>
        </button>

        <button
          v-for="opt in filteredOptions"
          :key="opt"
          type="button"
          class="flex w-full cursor-pointer items-center justify-between px-2.5 py-1.5 text-left font-mono hover:bg-white/10"
          :style="props.modelValue === opt ? { color: 'var(--dba-accent)', fontWeight: 600 } : undefined"
          @click="selectValue(opt)"
        >
          <span class="truncate">{{ opt }}</span>
        </button>

        <div
          v-if="filteredOptions.length === 0 && !props.allLabel.toLowerCase().includes(query.trim().toLowerCase())"
          class="px-2.5 py-2 text-center"
          style="color: var(--dba-muted)"
        >
          No matches
        </div>
      </div>
    </div>
  </div>
</template>
