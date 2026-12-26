<script setup>
// Z-Reading — end-of-shift. Same data as X-Reading plus a closing-cash
// field and a "Close Shift & Print" action that flips the local
// cashOnHand row to status:closed on success.
import { computed, onMounted, ref, watch } from 'vue'
import ReportHeader from '../../components/ReportHeader.vue'
import EmptyState from '../../components/EmptyState.vue'
import { useTenantStore } from '../../stores/tenant'
import { useAuthStore } from '../../stores/auth'
import { useTenantTerminalsStore } from '../../stores/tenantTerminals'
import { useActiveTerminalStore } from '../../stores/activeTerminal'
import { useCashOnHandStore } from '../../stores/cashOnHand'
import { getXReading } from '../../api/reports'
import { listUsers } from '../../api/users'
import { printXZReading } from '../../utils/printerRouter'
import { assetUrl } from '../../api/client'
import { money, todayISO, formatDate, formatDateTime } from '../../utils/format'

const tenant    = useTenantStore()
const auth      = useAuthStore()
const terminals = useTenantTerminalsStore()
const activeTerminal = useActiveTerminalStore()
const cashOnHand = useCashOnHandStore()

// Cashier filter is optional. Default view is the per-terminal aggregate;
// operators pick a specific cashier when they want to close their own
// shift or inspect someone else's numbers.
const canPickCashier = computed(() => true)
// Close Shift only makes sense when a specific cashier is in context AND
// that cashier matches the signed-in user — the cash-on-hand store close
// action operates on this browser's open row, which belongs to this user.
const canCloseOwnShift = computed(
  () => !!filterCashierUuid.value && filterCashierUuid.value === (auth.user?.uuid || '')
)

const filterTerminalUuid = ref('')
const filterCashierUuid  = ref('')
const filterBusinessDate = ref(todayISO())

const payload = ref(null)
const loading = ref(false)
const error = ref('')
const flash = ref('')
const printing = ref(false)
const closing = ref(false)
const cashiers = ref([])

// Closing-cash + optional operator note live only in this view.
const closingCash = ref('')
const closeNote   = ref('')

onMounted(async () => {
  activeTerminal.bind(auth.tenantUuid || tenant.current?.uuid || '')
  filterTerminalUuid.value = activeTerminal.uuid || ''
  // Z-reading defaults the cashier to the signed-in user because the
  // primary action on this page is closing one's own shift. Clearing to
  // "All cashiers" is still allowed — the view just drops back to an
  // aggregate reprint view with the Close button disabled.
  filterCashierUuid.value = auth.user?.uuid || ''
  try {
    await terminals.fetch({ tenant_uuid: auth.tenantUuid || '', status: ['active'] })
  } catch (_) { /* non-fatal */ }
  try {
    const res = await listUsers({ tenant_uuid: auth.tenantUuid || '', status: ['active'] })
    cashiers.value = Array.isArray(res?.results) ? res.results : []
  } catch (_) { cashiers.value = [] }
  if (activeTerminal.uuid) {
    await cashOnHand.fetchForToday({
      tenantUuid: auth.tenantUuid || '',
      terminalUuid: activeTerminal.uuid,
      userUuid: auth.user?.uuid || ''
    })
  }
  reload()
})

const activeTerminalRecord = computed(() =>
  terminals.items.find((t) => t.uuid === activeTerminal.uuid) || null
)

// Same gating rule as X — only trust the local openingCash when the
// filter targets the browser's active terminal + today's business_date.
const openingCash = computed(() => {
  if (!cashOnHand.current) return null
  if (filterTerminalUuid.value !== activeTerminal.uuid) return null
  if (filterBusinessDate.value !== todayISO()) return null
  return cashOnHand.openingAmount
})

// Shift already closed? Drives the "This is a reprint" banner + button
// swap so the operator can't accidentally re-close.
const alreadyClosed = computed(
  () => (cashOnHand.current?.status || 'open') === 'closed'
       && filterTerminalUuid.value === activeTerminal.uuid
       && filterBusinessDate.value === todayISO()
)
const closedAt = computed(() => cashOnHand.current?.closed_at || null)

async function reload() {
  // Cashier is optional — only terminal + business_date are required.
  // When empty, the backend aggregates across every cashier on the terminal.
  if (!filterTerminalUuid.value || !filterBusinessDate.value) {
    payload.value = null
    return
  }
  loading.value = true
  error.value = ''
  try {
    payload.value = await getXReading({
      tenant_uuid: auth.tenantUuid || tenant.current?.uuid || '',
      terminal_uuid: filterTerminalUuid.value,
      cashier_uuid: filterCashierUuid.value || undefined,
      business_date: filterBusinessDate.value
    })
  } catch (e) {
    error.value = e?.message || 'Failed to load Z-Reading'
    payload.value = null
  } finally {
    loading.value = false
  }
}

const methodsSorted = computed(() => {
  const list = Array.isArray(payload.value?.by_method) ? [...payload.value.by_method] : []
  return list.sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0))
})
const expectedInDrawer = computed(() => {
  if (openingCash.value == null) return null
  return Number(openingCash.value || 0) + Number(payload.value?.cash_total || 0)
})
const closingCashNum = computed(() => {
  const s = String(closingCash.value).trim()
  if (s === '') return null
  const n = Number(s)
  return isNaN(n) ? null : n
})
const overShort = computed(() => {
  if (closingCashNum.value == null || expectedInDrawer.value == null) return null
  return closingCashNum.value - expectedInDrawer.value
})

// Disable the close button when:
//   - no payload loaded,
//   - no closing_cash entered,
//   - shift already closed (handled by the reprint branch — button hidden),
//   - the filter is pointed at "All cashiers" or someone else (the cash-
//     on-hand store close() operates on *this browser's* open row, so
//     closing on behalf of a peer isn't supported by the stub).
const canCloseAndPrint = computed(() =>
  !!payload.value
  && closingCashNum.value != null
  && !alreadyClosed.value
  && !!cashOnHand.current?.uuid
  && canCloseOwnShift.value
)
// Reason surfaced in the button tooltip when disabled, so the operator
// knows why the action isn't available instead of guessing.
const closeDisabledReason = computed(() => {
  if (!payload.value) return 'Load a reading first'
  if (!filterCashierUuid.value) return 'Pick a specific cashier (yourself) to close the shift'
  if (!canCloseOwnShift.value) return 'You can only close your own shift'
  if (closingCashNum.value == null) return 'Enter the closing drawer total first'
  if (!cashOnHand.current?.uuid) return 'No open shift found on this browser for this terminal + date'
  if (alreadyClosed.value) return 'Shift already closed'
  return ''
})

function buildPrinterCfg() {
  const terminal = activeTerminalRecord.value
    || terminals.items.find((t) => t.uuid === filterTerminalUuid.value)
    || null
  if (!terminal) return null
  return {
    terminal,
    printerCfg: {
      printerType: terminal.printer_type,
      printerConnection: terminal.printer_connection,
      receiptCopies: Number(terminal.receipt_copies) || 1,
      printerIp: terminal.printer_ip || null,
      printerPort: Number(terminal.printer_port) || null,
    }
  }
}

// Reprint path — identical to X-Reading's Print button.
async function doPrintReprint() {
  if (!payload.value) return
  const cfg = buildPrinterCfg()
  if (!cfg) {
    flash.value = 'No terminal in context — pair a terminal first.'
    return
  }
  printing.value = true
  try {
    await printXZReading(payload.value, tenant.current, cfg.printerCfg, {
      reportType: 'z-reading',
      openingCash: openingCash.value,
      closingCash: Number(cashOnHand.current?.closing_cash) || undefined,
      reportedAt: new Date(),
      copies: 1,
      assetUrl,
      connection: cfg.printerCfg.printerConnection
    })
    flash.value = 'Reprinted Z-Reading'
  } catch (e) {
    flash.value = e?.message || 'Printer error'
  } finally {
    printing.value = false
  }
}

// Primary path — print first, then flip the local cash-on-hand row to
// closed. Print-before-close means a printer failure doesn't leave the
// shift in a half-closed state where you can't retry the print.
async function doCloseAndPrint() {
  if (!canCloseAndPrint.value) return
  const cfg = buildPrinterCfg()
  if (!cfg) {
    flash.value = 'No terminal in context — pair a terminal first.'
    return
  }
  closing.value = true
  try {
    await printXZReading(payload.value, tenant.current, cfg.printerCfg, {
      reportType: 'z-reading',
      openingCash: openingCash.value,
      closingCash: closingCashNum.value,
      reportedAt: new Date(),
      copies: 1,
      assetUrl,
      connection: cfg.printerCfg.printerConnection
    })
    await cashOnHand.close({
      closing_cash: closingCashNum.value,
      close_note: closeNote.value || null
    })
    flash.value = 'Shift closed and Z-Reading printed'
  } catch (e) {
    flash.value = e?.message || 'Could not close shift'
  } finally {
    closing.value = false
  }
}

watch(flash, (v) => { if (v) setTimeout(() => { flash.value = '' }, 3000) })
</script>

<template>
  <div class="flex h-full flex-col gap-4 overflow-auto pb-8">
    <ReportHeader title="Z-Reading"
                  description="End-of-shift close. Prints the reading and locks the local cash-on-hand row."
                  mode="none"
                  :show-export="false"
                  :loading="loading" />

    <!-- Filter card -->
    <div class="card">
      <div class="card-body flex flex-col gap-3 sm:flex-row sm:items-end sm:gap-4">
        <div class="flex min-w-0 flex-1 flex-wrap gap-3">
          <div class="flex flex-col gap-1">
            <label class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">Date</label>
            <input type="date" v-model="filterBusinessDate" class="input !py-1 !text-xs w-40" />
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">Terminal</label>
            <select v-model="filterTerminalUuid" class="input !py-1 !text-xs w-48">
              <option value="">— pick terminal —</option>
              <option v-for="t in terminals.activeItems" :key="t.uuid" :value="t.uuid">
                #{{ t.terminal_number }} {{ t.printer_name ? '· ' + t.printer_name : '' }}
              </option>
            </select>
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">Cashier (optional)</label>
            <select v-model="filterCashierUuid" class="input !py-1 !text-xs w-48">
              <option value="">All cashiers</option>
              <option v-for="u in cashiers" :key="u.uuid" :value="u.uuid">{{ u.name || u.username }}</option>
            </select>
          </div>
        </div>
        <div class="flex shrink-0 gap-2">
          <button class="btn-secondary !text-xs" :disabled="loading" @click="reload">⟳ Refresh</button>
          <button v-if="alreadyClosed"
                  class="btn-primary !text-xs"
                  :disabled="!payload || printing"
                  @click="doPrintReprint">
            {{ printing ? 'Printing…' : '⎙ Print' }}
          </button>
          <button v-else
                  class="btn-primary !text-xs"
                  :disabled="!canCloseAndPrint || closing"
                  :title="closeDisabledReason"
                  @click="doCloseAndPrint">
            {{ closing ? 'Closing…' : '⎙ Close Shift & Print' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="flash" class="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
      {{ flash }}
    </div>
    <div v-if="error" class="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300">
      {{ error }}
    </div>

    <!-- Data card -->
    <div class="card">
      <div v-if="loading" class="card-body text-center text-sm text-slate-500 dark:text-slate-400">
        Loading Z-Reading…
      </div>
      <div v-else-if="!payload" class="card-body">
        <EmptyState title="No reading loaded"
                    message="Pick a date, terminal and cashier, then press Refresh." />
      </div>
      <div v-else class="card-body space-y-4">
        <!-- Already-closed banner -->
        <div v-if="alreadyClosed"
             class="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Shift closed at {{ closedAt ? formatDateTime(closedAt) : '—' }}. This is a reprint.
        </div>

        <!-- Header row -->
        <div class="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
          <div class="min-w-0">
            <div class="text-sm font-bold text-slate-800 dark:text-slate-100">
              Terminal #{{ payload.terminal?.terminal_number || '—' }}
              <span v-if="payload.terminal?.printer_name"
                    class="font-normal text-slate-500 dark:text-slate-400">· {{ payload.terminal.printer_name }}</span>
            </div>
            <div class="text-xs text-slate-500 dark:text-slate-400">
              {{ payload.cashier?.name || 'All cashiers' }} · {{ formatDate(payload.business_date) }}
            </div>
          </div>
          <div class="text-right text-xs text-slate-500 dark:text-slate-400">
            <div>{{ payload.first_payment_at ? formatDateTime(payload.first_payment_at) : '—' }}</div>
            <div>→ {{ payload.last_payment_at ? formatDateTime(payload.last_payment_at) : '—' }}</div>
            <div class="mt-1 font-semibold text-slate-700 dark:text-slate-300">
              {{ payload.txn_count || 0 }} payments
            </div>
          </div>
        </div>

        <!-- Opening cash -->
        <div v-if="openingCash != null"
             class="flex items-center justify-between rounded-md bg-slate-50 px-3 py-2 text-sm dark:bg-slate-800">
          <span class="font-medium text-slate-600 dark:text-slate-300">Opening cash (float)</span>
          <span class="font-semibold text-slate-800 dark:text-slate-100">{{ money(openingCash) }}</span>
        </div>

        <!-- Payment-method breakdown -->
        <div>
          <div class="mb-2 text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">
            Payment methods
          </div>
          <div class="overflow-x-auto">
            <table class="table w-full text-sm">
              <thead class="bg-slate-50 dark:bg-slate-800">
                <tr>
                  <th>Method</th>
                  <th class="text-right">Count</th>
                  <th class="text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!methodsSorted.length">
                  <td colspan="3" class="py-3 text-center text-xs text-slate-400 dark:text-slate-500">No payments yet.</td>
                </tr>
                <tr v-for="m in methodsSorted" :key="m.payment_method"
                    class="border-b border-slate-100 dark:border-slate-800">
                  <td class="font-medium">{{ m.payment_method }}</td>
                  <td class="text-right">{{ m.count }}</td>
                  <td class="text-right font-semibold">{{ money(m.amount) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Totals -->
        <div class="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-sm dark:border-slate-800">
          <div class="text-slate-500 dark:text-slate-400">Subtotal</div>
          <div class="text-right font-medium">{{ money(payload.subtotal_total) }}</div>
          <div class="text-slate-500 dark:text-slate-400">Discounts</div>
          <div class="text-right text-amber-700">− {{ money(payload.discount_total) }}</div>
          <div class="text-slate-700 dark:text-slate-200 font-semibold">Gross</div>
          <div class="text-right font-bold text-emerald-700">{{ money(payload.gross_total) }}</div>
        </div>

        <!-- Cash / non-cash split -->
        <div class="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <div class="text-slate-500 dark:text-slate-400">Cash</div>
          <div class="text-right">{{ money(payload.cash_total) }}</div>
          <div class="text-slate-500 dark:text-slate-400">Non-cash</div>
          <div class="text-right">{{ money(payload.non_cash_total) }}</div>
        </div>

        <!-- Expected in drawer -->
        <div v-if="expectedInDrawer != null"
             class="flex items-center justify-between rounded-md border border-brand-200 bg-brand-50 px-3 py-2 text-sm dark:border-brand-900 dark:bg-brand-950/40">
          <span class="font-medium text-brand-700 dark:text-brand-300">Expected in drawer</span>
          <span class="font-bold text-brand-800 dark:text-brand-200">{{ money(expectedInDrawer) }}</span>
        </div>

        <!-- Closing cash input + over/short — hidden once already closed
             so the reprint path doesn't look like it's asking for a new value. -->
        <div v-if="!alreadyClosed"
             class="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800">
          <div class="flex flex-col gap-1">
            <label class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">Closing cash (drawer count)</label>
            <input type="number" min="0" step="0.01" inputmode="decimal" v-model="closingCash"
                   class="input !py-1 !text-xs w-48"
                   placeholder="0.00" />
          </div>
          <div class="flex flex-col gap-1">
            <label class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">Note (optional)</label>
            <input v-model="closeNote" class="input !py-1 !text-xs w-full" placeholder="e.g. short ₱20 — missing change" />
          </div>
          <div v-if="overShort != null"
               class="flex items-center justify-between pt-1 text-sm">
            <span class="font-medium text-slate-600 dark:text-slate-300">Over / short</span>
            <span class="font-bold"
                  :class="overShort === 0
                          ? 'text-emerald-700'
                          : overShort > 0
                            ? 'text-blue-700 dark:text-blue-300'
                            : 'text-rose-700 dark:text-rose-300'">
              {{ overShort > 0 ? '+' : '' }}{{ money(overShort) }}
            </span>
          </div>
        </div>

        <!-- Reprint view of stored close values -->
        <div v-else class="space-y-1 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800">
          <div class="flex items-center justify-between">
            <span class="font-medium text-slate-600 dark:text-slate-300">Closing cash (recorded)</span>
            <span class="font-semibold">{{ money(cashOnHand.current?.closing_cash) }}</span>
          </div>
          <div v-if="cashOnHand.current?.close_note" class="text-xs text-slate-500 dark:text-slate-400">
            {{ cashOnHand.current.close_note }}
          </div>
        </div>

        <!-- Voids -->
        <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span>Voids</span>
          <span>{{ payload.void_count || 0 }} × {{ money(payload.void_total) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
