<script setup>
// X-Reading — mid-shift snapshot. Non-destructive: calling this view (and
// Print) does NOT close the cash-on-hand row. The closing side lives in
// ZReadingReportView.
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

// Cashier filter is optional for everyone with access to this page.
// Default is blank → aggregates across every cashier that rang up a sale
// on the chosen (terminal × date). Operators who want their own numbers
// pick themselves from the dropdown.
const canPickCashier = computed(() => true)

// ─── Filters ───
const filterTerminalUuid = ref('')
const filterCashierUuid  = ref('')
const filterBusinessDate = ref(todayISO())

const payload = ref(null)
const loading = ref(false)
const error = ref('')
const flash = ref('')
const printing = ref(false)
const cashiers = ref([])

// No default cashier — the filter is optional. Operators who want their
// own numbers can pick themselves from the dropdown; the default view is
// the per-terminal aggregate for today.
onMounted(async () => {
  activeTerminal.bind(auth.tenantUuid || tenant.current?.uuid || '')
  filterTerminalUuid.value = activeTerminal.uuid || ''
  filterCashierUuid.value = ''
  try {
    await terminals.fetch({ tenant_uuid: auth.tenantUuid || '', status: ['active'] })
  } catch (_) { /* non-fatal — picker simply shows the current terminal */ }
  if (canPickCashier.value) {
    try {
      const res = await listUsers({ tenant_uuid: auth.tenantUuid || '', status: ['active'] })
      cashiers.value = Array.isArray(res?.results) ? res.results : []
    } catch (_) { cashiers.value = [] }
  }
  // Also hydrate the local cashOnHand row so the "Opening cash" line can
  // surface when the active terminal matches the filter + today's date.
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

// Only expose the local openingCash when the filter targets the terminal
// the browser is currently operating as AND for today's business_date —
// otherwise it belongs to someone else's shift and we have no basis.
const openingCash = computed(() => {
  if (!cashOnHand.current) return null
  if (filterTerminalUuid.value !== activeTerminal.uuid) return null
  if (filterBusinessDate.value !== todayISO()) return null
  return cashOnHand.openingAmount
})

async function reload() {
  // Cashier is optional — only terminal + business_date are required.
  // An empty cashier filter asks the backend for the per-terminal aggregate.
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
    error.value = e?.message || 'Failed to load X-Reading'
    payload.value = null
  } finally {
    loading.value = false
  }
}

// Sorted + totals derived from payload.
const methodsSorted = computed(() => {
  const list = Array.isArray(payload.value?.by_method) ? [...payload.value.by_method] : []
  return list.sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0))
})
const expectedInDrawer = computed(() => {
  if (openingCash.value == null) return null
  return Number(openingCash.value || 0) + Number(payload.value?.cash_total || 0)
})

async function doPrint() {
  if (!payload.value) return
  const terminal = activeTerminalRecord.value
    || terminals.items.find((t) => t.uuid === filterTerminalUuid.value)
    || null
  if (!terminal) {
    flash.value = 'No terminal in context — pair a terminal first.'
    return
  }
  const printerCfg = {
    printerType: terminal.printer_type,
    printerConnection: terminal.printer_connection,
    receiptCopies: Number(terminal.receipt_copies) || 1,
    printerIp: terminal.printer_ip || null,
    printerPort: Number(terminal.printer_port) || null,
  }
  printing.value = true
  try {
    await printXZReading(payload.value, tenant.current, printerCfg, {
      reportType: 'x-reading',
      openingCash: openingCash.value,
      reportedAt: new Date(),
      copies: 1,
      assetUrl,
      connection: printerCfg.printerConnection
    })
    flash.value = 'Printed X-Reading'
  } catch (e) {
    flash.value = e?.message || 'Printer error'
  } finally {
    printing.value = false
  }
}

watch(flash, (v) => { if (v) setTimeout(() => { flash.value = '' }, 3000) })
</script>

<template>
  <div class="flex h-full flex-col gap-4 overflow-auto pb-8">
    <ReportHeader title="X-Reading"
                  description="Mid-shift snapshot for the selected terminal + cashier. Does not close the shift."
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
          <button class="btn-primary !text-xs"
                  :disabled="!payload || printing"
                  @click="doPrint">
            {{ printing ? 'Printing…' : '⎙ Print' }}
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
        Loading X-Reading…
      </div>
      <div v-else-if="!payload" class="card-body">
        <EmptyState title="No reading loaded"
                    message="Pick a date, terminal and cashier, then press Refresh." />
      </div>
      <div v-else class="card-body space-y-4">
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

        <!-- Opening cash — only when we can trust the local store -->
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

        <!-- Voids -->
        <div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span>Voids</span>
          <span>{{ payload.void_count || 0 }} × {{ money(payload.void_total) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
