<script setup>
import { ref } from 'vue'

const props = defineProps({
  title:          { type: String, required: true },
  subtitle:       { type: String, default: '' },
  count:          { type: Number, default: 0 },
  loading:        { type: Boolean, default: false },
  defaultOpen:    { type: Boolean, default: false }
})
const emit = defineEmits(['refresh'])

const open = ref(props.defaultOpen)
function toggle() { open.value = !open.value }
function refresh(e) { e.stopPropagation(); emit('refresh') }
</script>

<template>
  <div class="border-t border-slate-100 dark:border-slate-800">
    <button type="button"
            class="flex w-full items-center justify-between px-4 py-3 text-left transition hover:bg-slate-50 dark:hover:bg-slate-800/40"
            :aria-expanded="open"
            @click="toggle">
      <div class="flex items-center gap-2">
        <svg viewBox="0 0 24 24"
             class="h-4 w-4 transition-transform text-slate-500 dark:text-slate-400"
             :class="open ? 'rotate-90' : ''"
             fill="none" stroke="currentColor" stroke-width="2"
             stroke-linecap="round" stroke-linejoin="round">
          <polyline points="9 18 15 12 9 6"/>
        </svg>
        <div>
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">
            {{ title }}
            <span class="ml-1 inline-flex min-w-[1.25rem] justify-center rounded-full bg-slate-100 dark:bg-slate-800 px-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              {{ count }}
            </span>
          </div>
          <div v-if="subtitle" class="text-xs text-slate-500 dark:text-slate-400">{{ subtitle }}</div>
        </div>
      </div>

      <button type="button"
              class="btn-ghost !text-xs"
              :disabled="loading"
              @click="refresh">
        {{ loading ? 'Refreshing…' : 'Refresh' }}
      </button>
    </button>

    <div v-if="open" class="px-4 pb-4">
      <div v-if="loading" class="mb-2 h-0.5 w-full overflow-hidden rounded bg-slate-100 dark:bg-slate-800">
        <div class="h-full w-1/3 animate-pulse bg-brand-400" />
      </div>
      <slot />
    </div>
  </div>
</template>
