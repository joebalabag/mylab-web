<script setup>
import { computed, ref, watch } from 'vue'
import Modal from './Modal.vue'

const props = defineProps({
  show: Boolean,
  terminals: { type: Array, default: () => [] },
  selectedUuid: { type: String, default: '' },
  title: { type: String, default: 'Select Terminal' },
  // When true, the modal cannot be dismissed without picking — used at
  // cashier mount time to block the view until a terminal is chosen.
  blocking: { type: Boolean, default: false },
  // Surfaces the "Go to Company Settings" shortcut inside the zero-terminals
  // state. Only admins / managers should see it; cashier role gets a plain
  // message pointing them at the manager.
  canManage: { type: Boolean, default: false }
})
const emit = defineEmits(['close', 'select', 'manage'])

const pending = ref('')

watch(
  () => props.show,
  (now) => {
    if (now) pending.value = props.selectedUuid || ''
  }
)

const active = computed(() => (props.terminals || []).filter((t) => t.status === 'active'))
const hasActive = computed(() => active.value.length > 0)

function confirm() {
  const t = active.value.find((x) => x.uuid === pending.value)
  if (!t) return
  emit('select', t)
  emit('close')
}

function closeIfAllowed() {
  if (props.blocking) return
  emit('close')
}
</script>

<template>
  <Modal
    :show="show"
    :title="title"
    size="md"
    @close="closeIfAllowed"
  >
    <div class="space-y-4">
      <p v-if="blocking" class="text-xs text-slate-600">
        Pick which terminal this station is operating as before you can take payments.
      </p>
      <p v-else class="text-xs text-slate-600">
        Switch the terminal this browser is tagged as. The choice is remembered on this device.
      </p>

      <div v-if="!hasActive" class="space-y-3">
        <div class="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          No active terminals configured. An admin must add one in <b>Company Settings → Terminals</b> before payments can be taken.
        </div>
        <button v-if="canManage" class="btn-primary" @click="emit('manage')">
          Go to Company Settings
        </button>
      </div>

      <div v-else class="space-y-2">
        <label
          v-for="t in active"
          :key="t.uuid"
          class="flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2 transition"
          :class="pending === t.uuid
            ? 'border-brand-500 bg-brand-50/60'
            : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50'"
        >
          <input type="radio" name="terminal-pick" :value="t.uuid" v-model="pending" class="mt-1 h-4 w-4" />
          <div class="flex-1">
            <div class="text-sm font-semibold text-slate-800">Terminal #{{ t.terminal_number }}</div>
            <div class="mt-0.5 text-xs text-slate-500">
              <template v-if="t.printer_name">{{ t.printer_name }} · </template>
              <span class="uppercase">{{ t.printer_type }}</span>
              <template v-if="t.printer_connection"> · {{ t.printer_connection }}</template>
            </div>
          </div>
        </label>
      </div>
    </div>

    <template #footer>
      <button
        v-if="!blocking"
        class="btn-secondary"
        @click="emit('close')"
      >
        Cancel
      </button>
      <button
        class="btn-primary"
        :disabled="!pending || !hasActive"
        @click="confirm"
      >
        Confirm
      </button>
    </template>
  </Modal>
</template>
