<script setup>
import { ref, watch } from 'vue'
import Modal from '../Modal.vue'

const props = defineProps({
  show:  { type: Boolean, default: false },
  url:   { type: String,  default: '' },
  title: { type: String,  default: 'Receipt' }
})
const emit = defineEmits(['update:show'])

const ZOOM_MIN  = 0.5
const ZOOM_MAX  = 4
const ZOOM_STEP = 0.25
const zoom = ref(1)

watch(() => props.show, (v) => { if (v) zoom.value = 1 })

function close()     { emit('update:show', false) }
function zoomIn()    { zoom.value = Math.min(ZOOM_MAX, +(zoom.value + ZOOM_STEP).toFixed(2)) }
function zoomOut()   { zoom.value = Math.max(ZOOM_MIN, +(zoom.value - ZOOM_STEP).toFixed(2)) }
function zoomReset() { zoom.value = 1 }
function onWheelZoom(e) {
  if (!props.show) return
  e.preventDefault()
  if (e.deltaY < 0) zoomIn()
  else zoomOut()
}
</script>

<template>
  <Modal :show="show" :title="title" size="xl" @close="close">
    <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
      <div class="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 shadow-sm">
        <button type="button" class="btn-icon !h-7 !w-7" :disabled="zoom <= ZOOM_MIN"
                title="Zoom out" @click="zoomOut">
          <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7"/>
            <line x1="8" y1="11" x2="14" y2="11"/>
            <line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
        </button>
        <div class="min-w-[3.5rem] px-2 text-center font-mono text-xs text-slate-700 dark:text-slate-200 select-none">
          {{ Math.round(zoom * 100) }}%
        </div>
        <button type="button" class="btn-icon !h-7 !w-7" :disabled="zoom >= ZOOM_MAX"
                title="Zoom in" @click="zoomIn">
          <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="7"/>
            <line x1="8" y1="11" x2="14" y2="11"/>
            <line x1="11" y1="8" x2="11" y2="14"/>
            <line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
        </button>
        <div class="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-700" />
        <button type="button" class="btn-icon !h-7 !w-7" :disabled="zoom === 1"
                title="Reset zoom" @click="zoomReset">
          <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round">
            <polyline points="1 4 1 10 7 10"/>
            <path d="M3.51 15a9 9 0 102.13-9.36L1 10"/>
          </svg>
        </button>
      </div>
      <div class="text-[10px] text-slate-500 dark:text-slate-400">Scroll wheel to zoom · drag scrollbars to pan</div>
    </div>

    <div class="max-h-[75vh] overflow-auto bg-slate-100 dark:bg-slate-800 rounded-lg"
         @wheel="onWheelZoom">
      <div class="flex min-h-[50vh] items-center justify-center p-2">
        <img v-if="url" :src="url"
             :style="{ zoom: zoom, transition: 'zoom 120ms ease-out' }"
             class="max-h-[70vh] w-auto object-contain select-none"
             draggable="false"
             alt="Payment receipt" />
      </div>
    </div>

    <template #footer>
      <a v-if="url" :href="url" target="_blank" rel="noopener"
         class="btn-secondary !text-xs">Open original</a>
      <button class="btn-primary" @click="close">Close</button>
    </template>
  </Modal>
</template>
