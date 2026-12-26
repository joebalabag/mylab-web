<script setup>
import { ref, watch } from 'vue'
import Modal from './Modal.vue'

const props = defineProps({
  // Controls visibility. Parent flips to true when a payment can't go
  // through without an opening-amount record.
  show: Boolean,
  // Blocking == no close button + no backdrop dismiss. Used at cashier
  // mount time to halt the view until the opening amount is declared.
  blocking: { type: Boolean, default: false },
  // Pre-fill (edit / top-up path). When present, the modal renders as
  // "Update opening amount" and the parent's @submit handler calls the
  // store's `update` instead of `open`.
  initial: { type: Object, default: null },
  // Optional context lines shown above the amount input: terminal number,
  // cashier name, business date. Purely informational.
  terminalLabel: { type: String, default: '' },
  cashierLabel: { type: String, default: '' },
  businessDate: { type: String, default: '' },
  // Mirror the saving/loading state from the store so the submit button
  // can show a spinner without the parent having to wire two props.
  submitting: { type: Boolean, default: false }
})
const emit = defineEmits(['close', 'submit'])

const amount = ref('')
const note = ref('')
const localError = ref('')

watch(
  () => props.show,
  (now) => {
    if (!now) return
    localError.value = ''
    if (props.initial) {
      amount.value = String(props.initial.opening_cash ?? '')
      note.value = props.initial.note || ''
    } else {
      amount.value = ''
      note.value = ''
    }
  }
)

function closeIfAllowed() {
  if (props.blocking) return
  emit('close')
}

function submit() {
  const n = Number(amount.value)
  if (!Number.isFinite(n) || n < 0) {
    localError.value = 'Opening amount must be a non-negative number.'
    return
  }
  localError.value = ''
  emit('submit', { opening_cash: n, note: note.value.trim() || null })
}
</script>

<template>
  <Modal
    :show="show"
    :title="initial ? 'Update opening amount' : 'Declare opening amount'"
    size="sm"
    @close="closeIfAllowed"
  >
    <div class="space-y-4">
      <p v-if="blocking" class="text-xs text-slate-600">
        Declare how much cash is in the drawer before you can take payments on this terminal.
      </p>
      <p v-else class="text-xs text-slate-600">
        Adjust today's opening float on this terminal. The cashier-sales report uses this as the reference starting balance.
      </p>

      <div class="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
        <div class="flex justify-between">
          <span>Terminal</span>
          <span class="font-semibold">{{ terminalLabel || '—' }}</span>
        </div>
        <div class="flex justify-between">
          <span>Cashier</span>
          <span class="font-semibold">{{ cashierLabel || '—' }}</span>
        </div>
        <div class="flex justify-between">
          <span>Business date</span>
          <span class="font-mono">{{ businessDate || '—' }}</span>
        </div>
      </div>

      <form id="cashOnHandGateForm" @submit.prevent="submit" class="space-y-3">
        <div>
          <label class="label">Opening amount (₱)</label>
          <input
            v-model="amount"
            type="number"
            min="0"
            step="0.01"
            class="input font-mono text-lg"
            autofocus
            placeholder="0.00"
          />
          <p class="mt-1 text-[11px] text-slate-500">Starting cash in the drawer at the beginning of the shift.</p>
        </div>

        <div>
          <label class="label">Note <span class="text-slate-400">(optional)</span></label>
          <input
            v-model="note"
            maxlength="200"
            class="input"
            placeholder="e.g. Rolled over from previous shift"
          />
        </div>

        <div v-if="localError" class="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {{ localError }}
        </div>
      </form>
    </div>

    <template #footer>
      <button
        v-if="!blocking"
        type="button"
        class="btn-secondary"
        :disabled="submitting"
        @click="emit('close')"
      >
        Cancel
      </button>
      <button
        type="submit"
        form="cashOnHandGateForm"
        class="btn-primary"
        :disabled="submitting"
      >
        {{ submitting ? 'Saving…' : initial ? 'Save' : 'Open shift' }}
      </button>
    </template>
  </Modal>
</template>
