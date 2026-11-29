<script setup>
import { ref, computed, onMounted } from 'vue'
import { useTenantStore } from '../stores/tenant'
import { useAuthStore } from '../stores/auth'
import { usePlansStore } from '../stores/plans'
import * as paymentsApi from '../api/tenantSubscriptionPayments'
import * as historyApi from '../api/tenantSubscriptionHistory'

import HeroStatusCard      from '../components/subscription/HeroStatusCard.vue'
import QueuedCycleBanner   from '../components/subscription/QueuedCycleBanner.vue'
import HistoryPanel        from '../components/subscription/HistoryPanel.vue'
import PaymentHistoryTable from '../components/subscription/PaymentHistoryTable.vue'
import CycleHistoryTable   from '../components/subscription/CycleHistoryTable.vue'
import RenewPaymentModal   from '../components/subscription/RenewPaymentModal.vue'
import ReceiptViewerModal  from '../components/subscription/ReceiptViewerModal.vue'
import { assetUrl } from '../api/client'

const tenant = useTenantStore()
const auth   = useAuthStore()
const plans  = usePlansStore()

/* ─── Toast ─── */
const toast = ref({ show: false, tone: 'emerald', msg: '' })
let toastTimer = null
function flash(msg, tone = 'emerald') {
  toast.value = { show: true, tone, msg }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => (toast.value.show = false), 2400)
}

/* ─── Snapshot refresh ─── */
const loading = ref(false)
const loadError = ref('')
async function reloadFromServer() {
  if (!tenant.current?.uuid) {
    loadError.value = 'No tenant is bound to this session yet.'
    return
  }
  loading.value = true
  loadError.value = ''
  try { await tenant.loadCurrentFromApi() }
  catch (e) { loadError.value = e?.message || 'Failed to refresh subscription' }
  finally { loading.value = false }
}

/* ─── Subscription state ─── */
const subscription = computed(() => tenant.current || {})

const subscriptionDaysRemaining = computed(() => {
  const exp = subscription.value.current_subscription_expiry
  if (!exp) return null
  const expTs = new Date(String(exp).replace(' ', 'T')).getTime()
  if (isNaN(expTs)) return null
  return Math.ceil((expTs - Date.now()) / (1000 * 60 * 60 * 24))
})
const subscriptionState = computed(() => {
  if (!subscription.value.current_subscription_plan_uuid) return 'none'
  const remain = subscriptionDaysRemaining.value
  if (remain == null) return 'active'
  if (remain < 0) return 'expired'
  const warn = Number(subscription.value.current_subscription_expiry_warning_days) || 0
  if (warn && remain <= warn) return 'expiring-soon'
  return 'active'
})
const pendingPayment = computed(() =>
  payments.value.find(p => (p.payment_status || '').toLowerCase() === 'pending') || null
)
const canSubmitPayment = computed(() =>
  (subscriptionState.value === 'expiring-soon' || subscriptionState.value === 'expired')
  && !scheduledCycle.value
  && !pendingPayment.value
)

/* ─── Plan list ─── */
async function loadAvailablePlans() {
  try { await plans.fetchAll({ status: ['active'] }) }
  catch (_) { /* admin-only endpoint — silently falls back inside the modal */ }
}
const availablePlans = computed(() =>
  plans.items.filter(p => {
    const isActive = p.status ? p.status === 'active' : p.active !== false
    const price = Number(p.price) || 0
    return isActive && price > 0
  })
)

/* ─── History ─── */
const payments = ref([])
const paymentsLoading = ref(false)
const paymentsError = ref('')
async function loadPaymentHistory() {
  if (!subscription.value.uuid) return
  paymentsLoading.value = true
  paymentsError.value = ''
  try {
    // page_size=50 covers almost all tenants in a single fetch so the client
    // `pendingPayment` gate doesn't silently miss a pending row that sits past
    // the first page. Backend still enforces one-pending-at-a-time; this just
    // keeps the frontend hint in sync for heavy-history tenants.
    const res = await paymentsApi.listPayments({ tenant_uuid: subscription.value.uuid, page_size: 50 })
    payments.value = Array.isArray(res?.results) ? res.results : []
  } catch (e) { paymentsError.value = e?.message || 'Failed to load payment history' }
  finally { paymentsLoading.value = false }
}

const history = ref([])
const historyLoading = ref(false)
const historyError = ref('')
function addDaysISO(iso, days) {
  if (!iso) return null
  const d = new Date(String(iso).replace(' ', 'T'))
  if (isNaN(d.getTime())) return null
  d.setDate(d.getDate() + Number(days || 0))
  return d
}
async function loadSubscriptionHistory() {
  if (!subscription.value.uuid) return
  historyLoading.value = true
  historyError.value = ''
  try {
    const res = await historyApi.listForTenant(subscription.value.uuid)
    const rows = Array.isArray(res?.results) ? res.results
                : Array.isArray(res) ? res : []
    history.value = rows
  } catch (e) { historyError.value = e?.message || 'Failed to load subscription history' }
  finally { historyLoading.value = false }
}

const scheduledCycle = computed(() =>
  history.value.find(h => (h.status || '').toLowerCase() === 'scheduled') || null
)

const subscriptionCycles = computed(() => {
  const now = Date.now()
  return history.value
    .map(h => {
      const start = h.subscription_start || h.start_date || null
      const startD = start ? new Date(String(start).replace(' ', 'T')) : null
      const explicitEnd = h.subscription_end || h.end_date || null
      const endD = explicitEnd
        ? new Date(String(explicitEnd).replace(' ', 'T'))
        : addDaysISO(start, h.subscription_days)
      let state = 'past'
      if (startD && startD.getTime() > now) state = 'upcoming'
      else if (endD && endD.getTime() >= now) state = 'current'
      return { ...h, _start: startD, _end: endD, _state: state }
    })
    .sort((a, b) => (b._start?.getTime() || 0) - (a._start?.getTime() || 0))
})

/* ─── Renew modal ─── */
const renewOpen = ref(false)
const renewMode = ref('renew')   // 'renew' | 'change'
function openRenew() {
  if (!canSubmitPayment.value) return
  renewMode.value = 'renew'
  renewOpen.value = true
}
function openChange() {
  if (!canSubmitPayment.value) return
  renewMode.value = 'change'
  renewOpen.value = true
}
async function onRenewSubmitted(detail) {
  if (detail?.mode === 'paypal' && detail?.activationMode === 'renewed') {
    flash('Payment received — subscription extended.')
  } else if (detail?.mode === 'paypal' && detail?.activationMode === 'immediate') {
    flash('Payment received — subscription activated.')
  } else if (detail?.mode === 'paypal' && detail?.activationMode === 'scheduled') {
    flash('Payment received — scheduled for your plan\'s expiry.')
  } else if (detail?.mode === 'receipt' && !detail?.conflict) {
    flash(detail?.category === 'renewal'
      ? 'Renewal submitted — pending platform review ✓'
      : 'Payment submitted — pending platform review ✓')
  }
  await loadPaymentHistory()
  await loadSubscriptionHistory()
  await reloadFromServer()
}

/* ─── Receipt viewer ─── */
const receiptView = ref({ show: false, url: '', title: '' })
function openReceiptView(p) {
  if (!p?.payment_attachment_file) return
  receiptView.value = {
    show: true,
    url: assetUrl(p.payment_attachment_file),
    title: `Receipt — ${p.subscription_plan_name || p.subscription_plan_code || 'Payment'}`
  }
}

onMounted(async () => {
  await reloadFromServer()
  loadAvailablePlans()
  loadPaymentHistory()
  loadSubscriptionHistory()
})
</script>

<template>
  <div class="space-y-4">
    <div class="card">
      <div class="card-header">
        <div>
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">Subscription</div>
          <div class="text-xs text-slate-500 dark:text-slate-400">Your plan, renewal, and history</div>
        </div>
        <div class="flex items-center gap-2">
          <span v-if="loading" class="text-xs text-brand-600">Refreshing…</span>
          <button class="btn-ghost !text-xs" :disabled="loading" @click="reloadFromServer">Reload</button>
        </div>
      </div>

      <transition name="fade">
        <div v-if="toast.show"
             class="border-t px-4 py-2 text-sm"
             :class="toast.tone === 'emerald'
                     ? 'border-emerald-100 bg-emerald-50 text-emerald-800'
                     : 'border-rose-100 bg-rose-50 text-rose-800'">
          {{ toast.msg }}
        </div>
      </transition>

      <div v-if="loadError" class="border-t border-rose-100 bg-rose-50 px-4 py-2 text-sm text-rose-700">
        {{ loadError }}
      </div>

      <HeroStatusCard
        :subscription="subscription"
        :subscription-state="subscriptionState"
        :days-remaining="subscriptionDaysRemaining"
        :scheduled-cycle-exists="!!scheduledCycle"
        :pending-payment-exists="!!pendingPayment"
        :available-plan-count="availablePlans.length"
        @renew="openRenew"
        @change="openChange"
      />

      <QueuedCycleBanner v-if="scheduledCycle" :cycle="scheduledCycle" />

      <HistoryPanel
        title="Payment history"
        subtitle="Most recent submissions"
        :count="payments.length"
        :loading="paymentsLoading"
        @refresh="loadPaymentHistory"
      >
        <div v-if="paymentsError" class="mb-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {{ paymentsError }}
        </div>
        <PaymentHistoryTable
          :payments="payments"
          :loading="paymentsLoading"
          @view-receipt="openReceiptView"
        />
      </HistoryPanel>

      <HistoryPanel
        title="Subscription history"
        subtitle="Every activated cycle for this store"
        :count="subscriptionCycles.length"
        :loading="historyLoading"
        @refresh="loadSubscriptionHistory"
      >
        <div v-if="historyError" class="mb-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {{ historyError }}
        </div>
        <CycleHistoryTable :cycles="subscriptionCycles" :loading="historyLoading" />
      </HistoryPanel>
    </div>

    <RenewPaymentModal
      :show="renewOpen"
      :mode="renewMode"
      :subscription="subscription"
      :subscription-state="subscriptionState"
      :plans="availablePlans"
      :tenant-uuid="subscription.uuid || auth.tenantUuid || ''"
      :can-submit="canSubmitPayment"
      :scheduled-cycle="scheduledCycle"
      :pending-payment="pendingPayment"
      @update:show="(v) => (renewOpen = v)"
      @submitted="onRenewSubmitted"
    />

    <ReceiptViewerModal
      :show="receiptView.show"
      :url="receiptView.url"
      :title="receiptView.title"
      @update:show="(v) => (receiptView.show = v)"
    />
  </div>
</template>
