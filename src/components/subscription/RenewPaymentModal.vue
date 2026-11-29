<script setup>
import { ref, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import Modal from '../Modal.vue'
import { money } from '../../utils/format'
import { assetUrl } from '../../api/client'
import { loadPaypalSdk } from '../../utils/paypalSdk'
import * as paymentsApi from '../../api/tenantSubscriptionPayments'
import * as aiExtractionApi from '../../api/aiExtraction'

const props = defineProps({
  show:              { type: Boolean, required: true },
  mode:              { type: String,  default: 'change', validator: (v) => ['renew', 'change'].includes(v) },
  subscription:      { type: Object,  required: true },
  subscriptionState: { type: String,  default: 'active' },
  plans:             { type: Array,   default: () => [] },
  tenantUuid:        { type: String,  default: '' },
  canSubmit:         { type: Boolean, default: false },
  scheduledCycle:    { type: Object,  default: null },
  pendingPayment:    { type: Object,  default: null }
})
const emit = defineEmits(['update:show', 'submitted'])

const modalTitle = computed(() => {
  if (props.mode === 'change') return 'Change subscription plan'
  if (props.subscriptionState === 'expired') return 'Reactivate subscription'
  return 'Renew subscription'
})

/* ─── Payment method presets ─── */
const PAYMENT_METHODS = [
  { value: 'ewallet',       label: 'E-Wallet (GCash / Maya / PayPal)' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'cash',          label: 'Cash / Over-the-counter' },
  { value: 'card',          label: 'Credit / Debit Card' },
  { value: 'other',         label: 'Other' }
]

const ACCOUNT_TYPE_LABELS = {
  gcash: 'GCash', maya: 'Maya', paypal: 'PayPal',
  bdo: 'BDO', bpi: 'BPI', metrobank: 'Metrobank', unionbank: 'UnionBank',
  landbank: 'Landbank', rcbc: 'RCBC', security_bank: 'Security Bank',
  other: 'Other'
}
const accountTypeLabel = (v) => ACCOUNT_TYPE_LABELS[v] || v || ''

const PAY_INSTRUCTIONS = {
  qrImageUrl: import.meta.env?.VITE_PAY_GCASH_QR_URL || ''
}

/* ─── Form state ─── */
const renewForm = ref({
  subscription_plan_uuid: '',
  amount_paid: '',
  payment_reference_number: '',
  payee_account_number: '',
  payment_method: 'ewallet',
  payment_method_name: 'GCash',
  payment_datetime: ''
})
const renewFile = ref(null)
const renewFileUrl = ref('')
const renewError = ref('')
const renewSaving = ref(false)
const changingPlan = ref(false)

/* ─── OCR extraction state ─── */
const extractionBusy = ref(false)
const extractionMessage = ref('')
const extractionTone = ref('slate')
const extractedFields = ref([])
const extractedFileUrl = ref('')
const extractionPayload = ref(null)

/* ─── Plan selection ─── */
const selectedPlanUuid = computed(() => renewForm.value.subscription_plan_uuid || '')
const rawSelectedPlan = computed(() =>
  (props.plans || []).find(p => p.uuid === selectedPlanUuid.value) || null
)
// Grandfathered PRICE only: when the selected plan is the tenant's current
// plan, use the tenant snapshot for `price` so a mid-cycle plan-price bump
// doesn't change the renewal cost. Duration and warn-days still come from
// the catalog, so an admin tuning a plan's days_duration (e.g. 30 → 45)
// is honored for renewals.
//
// Fallback for `mode='renew'`: if the plans list is empty (tenant token can't
// hit the admin-only plans endpoint), synthesize a minimal plan object from
// the tenant snapshot so the pill, PayPal copy, and outcome summary still
// render instead of collapsing to a raw UUID input.
const selectedPlan = computed(() => {
  const s = props.subscription || {}
  const raw = rawSelectedPlan.value

  if (!raw) {
    if (props.mode === 'renew' && s.current_subscription_plan_uuid
        && selectedPlanUuid.value === s.current_subscription_plan_uuid) {
      return {
        uuid: s.current_subscription_plan_uuid,
        code: s.current_subscription_plan_code || '',
        name: s.current_subscription_plan_name || 'Current plan',
        price: Number(s.current_subscription_plan_amount) || 0,
        days_duration: Number(s.current_subscription_days) || 0,
        features: '',
      }
    }
    return null
  }

  const isCurrent = raw.uuid && raw.uuid === s.current_subscription_plan_uuid
  if (!isCurrent) return raw
  const amount = Number(s.current_subscription_plan_amount)
  return {
    ...raw,
    price: amount > 0 ? amount : raw.price,
  }
})
const planCount = computed(() => (props.plans || []).length)
// Renew mode locks the pill to the current plan — no [change] link ever.
const canChangePlan = computed(() => props.mode === 'change' && planCount.value >= 2)

const qrImageForPayment = computed(() =>
  (selectedPlan.value?.qrcode_for_payment ? assetUrl(selectedPlan.value.qrcode_for_payment) : '') ||
  PAY_INSTRUCTIONS.qrImageUrl
)

const featuresToList = (text) => String(text || '')
  .split(/\r?\n/)
  .map(s => s.trim())
  .filter(Boolean)

function pickPlan(uuid) {
  renewForm.value.subscription_plan_uuid = uuid
  const plan = (props.plans || []).find(p => p.uuid === uuid)
  let planPrice = Number(plan?.price) || 0
  // Grandfathered pre-fill: if this is the tenant's current plan, use their
  // recorded amount regardless of catalog drift.
  if (uuid && uuid === props.subscription?.current_subscription_plan_uuid) {
    const grandfathered = Number(props.subscription?.current_subscription_plan_amount) || 0
    if (grandfathered > 0) planPrice = grandfathered
  }
  const current = Number(renewForm.value.amount_paid) || 0
  if (!current) renewForm.value.amount_paid = planPrice
  changingPlan.value = false
}

function initPlanSelection() {
  const list = props.plans || []
  if (props.mode === 'renew') {
    // Renew always targets the tenant's current plan, regardless of list size.
    const current = props.subscription?.current_subscription_plan_uuid
    if (!current) return
    if (list.some(p => p.uuid === current)) {
      pickPlan(current)
      return
    }
    // Plan list didn't surface the current plan (e.g. tenant-token case).
    // Set the uuid directly; pre-fill grandfathered amount.
    renewForm.value.subscription_plan_uuid = current
    const grandfathered = Number(props.subscription?.current_subscription_plan_amount) || 0
    if (grandfathered > 0) renewForm.value.amount_paid = grandfathered
    return
  }
  // 'change' mode: auto-select when single plan, else pre-select current.
  if (list.length === 1) {
    pickPlan(list[0].uuid)
    return
  }
  const current = props.subscription?.current_subscription_plan_uuid
  if (current && list.some(p => p.uuid === current)) {
    pickPlan(current)
  }
}

/* ─── Datetime helpers ─── */
function toDatetimeLocal(iso) {
  if (!iso) return ''
  const d = new Date(String(iso))
  if (isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
         `T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function fromDatetimeLocal(local) {
  if (!local) return undefined
  const d = new Date(local)
  if (isNaN(d.getTime())) return undefined
  const pad = (n) => String(n).padStart(2, '0')
  const offsetMin = -d.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const absMin = Math.abs(offsetMin)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
         `T${pad(d.getHours())}:${pad(d.getMinutes())}:00` +
         `${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`
}

/* ─── OCR extraction ─── */
async function runExtraction(file) {
  extractionBusy.value = true
  extractionMessage.value = 'Reading receipt…'
  extractionTone.value = 'slate'
  extractedFields.value = []
  extractedFileUrl.value = ''
  extractionPayload.value = null
  try {
    const res = await aiExtractionApi.extractReceipt(file)
    extractedFileUrl.value = res?.file_url || ''
    extractionPayload.value = res?.extraction || null
    const x = res?.extraction || null
    if (!x) {
      extractionTone.value = 'slate'
      extractionMessage.value = extractedFileUrl.value
        ? 'Receipt uploaded, but no fields could be read. Please fill them in manually.'
        : 'No fields could be read from the image. Please fill them in manually.'
      return
    }
    const filled = []
    if (x.payment_reference_number) { renewForm.value.payment_reference_number = x.payment_reference_number; filled.push('reference number') }
    if (x.payee_account_number)     { renewForm.value.payee_account_number     = x.payee_account_number;     filled.push('payee account')   }
    if (x.payment_method)           { renewForm.value.payment_method           = x.payment_method;           filled.push('method')          }
    if (x.payment_method_name)      { renewForm.value.payment_method_name      = x.payment_method_name;      filled.push('method name')     }
    if (x.payment_datetime) {
      const dt = toDatetimeLocal(x.payment_datetime)
      if (dt) { renewForm.value.payment_datetime = dt; filled.push('date & time') }
    }
    if (x.amount_paid != null) {
      renewForm.value.amount_paid = Number(x.amount_paid) || renewForm.value.amount_paid
      filled.push('amount paid')
    }
    extractedFields.value = filled
    if (filled.length) {
      extractionTone.value = 'emerald'
      const conf = x.confidence != null ? ` (confidence ${Math.round(Number(x.confidence) * 100)}%)` : ''
      extractionMessage.value = `Auto-filled ${filled.join(', ')}${conf}. Please double-check before submitting.`
    } else {
      extractionMessage.value = 'Image processed, but no known fields matched. Please fill them in manually.'
    }
  } catch (e) {
    extractionTone.value = 'rose'
    extractionMessage.value = e?.message || 'Extraction failed. You can still fill the fields manually.'
  } finally {
    extractionBusy.value = false
  }
}

function onReceiptPick(e) {
  const file = e.target.files?.[0]
  if (!file) return
  renewFile.value = file
  if (renewFileUrl.value) URL.revokeObjectURL(renewFileUrl.value)
  renewFileUrl.value = URL.createObjectURL(file)
  runExtraction(file)
}
function discardReceiptPick() {
  renewFile.value = null
  if (renewFileUrl.value) URL.revokeObjectURL(renewFileUrl.value)
  renewFileUrl.value = ''
  const el = document.getElementById('renew-receipt-input')
  if (el) el.value = ''
  extractionMessage.value = ''
  extractedFields.value = []
  extractedFileUrl.value = ''
  extractionPayload.value = null
}

function resetForm() {
  renewForm.value = {
    subscription_plan_uuid: '',
    amount_paid: '',
    payment_reference_number: '',
    payee_account_number: '',
    payment_method: 'ewallet',
    payment_method_name: 'GCash',
    payment_datetime: ''
  }
  renewError.value = ''
  renewSaving.value = false
  changingPlan.value = false
  discardReceiptPick()
}

/* ─── Submit (manual receipt path) ─── */
async function submitRenewal() {
  renewError.value = ''
  if (!props.canSubmit) {
    renewError.value = 'Payment submission is not available for this subscription state.'
    return
  }
  if (!renewForm.value.subscription_plan_uuid) {
    renewError.value = 'Please choose a subscription plan.'
    return
  }
  if (!renewFile.value) {
    renewError.value = 'Please attach a proof-of-payment image.'
    return
  }
  if (extractionBusy.value) {
    renewError.value = 'Please wait for the receipt to finish processing.'
    return
  }
  if (!extractedFileUrl.value) {
    renewError.value = "Receipt upload didn't complete. Re-select the image and try again."
    return
  }
  const amt = Number(renewForm.value.amount_paid)
  if (!(amt >= 0)) {
    renewError.value = 'Enter the amount paid.'
    return
  }
  renewSaving.value = true
  try {
    const payload = {
      tenant_uuid: props.tenantUuid || undefined,
      subscription_plan_uuid: renewForm.value.subscription_plan_uuid,
      amount_paid: Number(renewForm.value.amount_paid) || 0,
      payment_attachment_url: extractedFileUrl.value,
      payment_reference_number: renewForm.value.payment_reference_number || undefined,
      payee_account_number: renewForm.value.payee_account_number || undefined,
      payment_method: renewForm.value.payment_method || undefined,
      payment_method_name: renewForm.value.payment_method_name || undefined,
      payment_datetime: fromDatetimeLocal(renewForm.value.payment_datetime),
      ai_extraction: extractionPayload.value || undefined
    }
    if (props.mode === 'renew') {
      await paymentsApi.uploadRenewal(payload)
    } else {
      await paymentsApi.uploadPayment(payload)
    }
    emit('submitted', { mode: 'receipt', category: props.mode === 'renew' ? 'renewal' : 'change' })
    emit('update:show', false)
  } catch (e) {
    const raw = e?.message || ''
    if (/scheduled subscription already exists/i.test(raw)) {
      emit('submitted', { mode: 'receipt', category: props.mode === 'renew' ? 'renewal' : 'change', conflict: 'scheduled-exists' })
      renewError.value = 'You already have a subscription queued. Wait until that cycle nears its expiry before submitting another payment.'
    } else {
      renewError.value = raw || 'Failed to submit payment'
    }
  } finally {
    renewSaving.value = false
  }
}

/* ─── PayPal smart button ─── */
const paypalClientId = String(import.meta.env?.VITE_PAYPAL_CLIENT_ID || '').trim()
const paypalCurrency = String(import.meta.env?.VITE_PAYPAL_CURRENCY || 'PHP').trim()
const paypalEnabled = computed(() => !!paypalClientId)
const paypalContainerRef = ref(null)
const paypalStatus = ref('')
const paypalStatusTone = ref('slate')
const paypalRenderedForPlan = ref('')
let paypalButtons = null

function setPaypalStatus(msg, tone = 'slate') {
  paypalStatus.value = msg
  paypalStatusTone.value = tone
}

async function renderPaypalButton() {
  if (!paypalEnabled.value) return
  if (!props.show || !props.canSubmit) return
  const planUuid = selectedPlanUuid.value
  if (!planUuid) return
  if (paypalRenderedForPlan.value === planUuid && paypalButtons) return

  await nextTick()
  const container = paypalContainerRef.value
  if (!container) return

  try { paypalButtons?.close?.() } catch (_) { /* SDK may not be loaded yet */ }
  paypalButtons = null
  container.innerHTML = ''

  let paypal
  try {
    paypal = await loadPaypalSdk({ clientId: paypalClientId, currency: paypalCurrency })
  } catch (e) {
    setPaypalStatus(e?.message || 'Failed to load the PayPal SDK.', 'rose')
    return
  }

  paypalButtons = paypal.Buttons({
    style: { layout: 'vertical', color: 'gold', shape: 'rect', label: 'paypal' },
    async createOrder() {
      setPaypalStatus('Opening PayPal…', 'slate')
      try {
        const call = props.mode === 'renew'
          ? paymentsApi.paypalCreateRenewalOrder
          : paymentsApi.paypalCreateOrder
        const res = await call({
          tenant_uuid: props.tenantUuid || undefined,
          subscription_plan_uuid: planUuid
        })
        const orderId = res?.order_id || res?.data?.order_id
        if (!orderId) throw new Error('Backend did not return a PayPal order id.')
        return orderId
      } catch (e) {
        setPaypalStatus(e?.message || 'Could not start PayPal checkout.', 'rose')
        throw e
      }
    },
    async onApprove(data) {
      setPaypalStatus('Confirming payment…', 'slate')
      try {
        const res = await paymentsApi.paypalCaptureOrder({
          tenant_uuid: props.tenantUuid || undefined,
          order_id: data.orderID
        })
        const mode = res?.activation_mode || res?.data?.activation_mode
        const msg = mode === 'renewed'
          ? 'Payment received — subscription extended.'
          : mode === 'immediate'
            ? 'Payment received — subscription activated.'
            : mode === 'scheduled'
              ? 'Payment received — subscription scheduled to activate on your current plan\'s expiry.'
              : 'Payment already processed.'
        setPaypalStatus(msg, 'emerald')
        emit('submitted', { mode: 'paypal', category: props.mode === 'renew' ? 'renewal' : 'change', activationMode: mode })
        emit('update:show', false)
      } catch (e) {
        const raw = e?.message || ''
        if (/scheduled subscription already exists/i.test(raw)) {
          emit('submitted', { mode: 'paypal', category: props.mode === 'renew' ? 'renewal' : 'change', conflict: 'scheduled-exists' })
          setPaypalStatus('You already have a subscription queued. No need to pay again yet.', 'rose')
        } else {
          setPaypalStatus(raw || `Capture failed. If PayPal charged you, contact support with the order id: ${data.orderID}`, 'rose')
        }
      }
    },
    onCancel() {
      setPaypalStatus('PayPal checkout cancelled.', 'slate')
    },
    onError(err) {
      setPaypalStatus(err?.message || 'PayPal reported an error.', 'rose')
    }
  })

  try {
    await paypalButtons.render(container)
    paypalRenderedForPlan.value = planUuid
  } catch (e) {
    setPaypalStatus(e?.message || 'Failed to render the PayPal button.', 'rose')
  }
}

/* ─── Watchers / lifecycle ─── */
watch(() => props.show, (v) => {
  if (v) {
    resetForm()
    initPlanSelection()
  } else {
    try { paypalButtons?.close?.() } catch (_) {}
    paypalButtons = null
    paypalRenderedForPlan.value = ''
    paypalStatus.value = ''
    paypalStatusTone.value = 'slate'
  }
})

watch(() => props.plans, () => {
  if (props.show && !renewForm.value.subscription_plan_uuid) initPlanSelection()
})

watch([selectedPlanUuid, () => props.show, () => props.canSubmit, paypalEnabled],
      () => renderPaypalButton(),
      { flush: 'post' })

onBeforeUnmount(() => {
  if (renewFileUrl.value) URL.revokeObjectURL(renewFileUrl.value)
  try { paypalButtons?.close?.() } catch (_) {}
})

function close() { emit('update:show', false) }
</script>

<template>
  <Modal :show="show" :title="modalTitle" size="xl" @close="close">
    <!-- Ineligible fallback — priority: scheduled > pending > renewal-window -->
    <div v-if="!canSubmit" class="rounded-md border px-3 py-3 text-sm"
         :class="scheduledCycle
                 ? 'border-brand-200 bg-brand-50 text-brand-900 dark:border-brand-900/50 dark:bg-brand-900/20 dark:text-brand-100'
                 : pendingPayment
                   ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-900/20 dark:text-amber-100'
                   : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'">
      <div v-if="scheduledCycle">
        <div class="font-semibold">Next subscription already queued</div>
        <div class="mt-0.5">
          <b>{{ scheduledCycle.subscription_plan_name || scheduledCycle.subscription_plan_code || 'Your next plan' }}</b>
          will activate when your current plan expires. You've already paid — no further action needed.
        </div>
      </div>
      <div v-else-if="pendingPayment">
        <div class="font-semibold">Payment awaiting review</div>
        <div class="mt-0.5">
          You submitted
          <b>{{ money(pendingPayment.amount_paid) }}</b>
          for <b>{{ pendingPayment.subscription_plan_name || pendingPayment.subscription_plan_code || 'your plan' }}</b>
          on <b>{{ pendingPayment.created_at ? new Date(pendingPayment.created_at).toLocaleString() : 'this account' }}</b>.
          Wait for platform review, or contact support to void it before submitting another.
        </div>
      </div>
      <div v-else>
        <div class="font-semibold">Renewal not yet available</div>
        <div class="mt-0.5">
          Your subscription hasn't entered the renewal window yet. The CTA will enable when it does.
        </div>
      </div>
    </div>

    <form v-else @submit.prevent="submitRenewal" class="space-y-5">
      <!-- ① Plan -->
      <section>
        <div class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">① Plan</div>
        <div v-if="selectedPlan" class="mt-1 flex flex-wrap items-center gap-2 rounded-lg border border-brand-200 bg-brand-50/40 dark:border-brand-900/60 dark:bg-brand-900/20 px-3 py-2">
          <span class="rounded bg-brand-100 px-2 py-0.5 font-mono text-[10px] font-bold text-brand-700 dark:bg-brand-900/60 dark:text-brand-200">
            {{ selectedPlan.code }}
          </span>
          <span class="text-sm font-semibold text-slate-800 dark:text-slate-100">{{ selectedPlan.name }}</span>
          <span class="text-xs text-slate-600 dark:text-slate-300">
            {{ money(selectedPlan.price) }} / {{ selectedPlan.days_duration }} day{{ selectedPlan.days_duration === 1 ? '' : 's' }}
            <span v-if="mode === 'renew'" class="ml-1 text-[10px] text-slate-500 dark:text-slate-400">(your current rate)</span>
          </span>
          <button v-if="canChangePlan"
                  type="button"
                  class="ml-auto btn-ghost !text-xs"
                  @click="changingPlan = !changingPlan">
            {{ changingPlan ? 'Done' : 'Change ▸' }}
          </button>
          <span v-else-if="mode === 'change'" class="ml-auto text-[11px] text-slate-500 dark:text-slate-400">(only plan available)</span>
        </div>

        <!-- Outcome summary — one line, mode-aware. -->
        <div v-if="selectedPlan && mode === 'renew'" class="mt-2 text-xs text-slate-600 dark:text-slate-300">
          Your subscription will be extended by
          <b>{{ selectedPlan.days_duration }} day{{ selectedPlan.days_duration === 1 ? '' : 's' }}</b>
          at <b>{{ money(selectedPlan.price) }}</b>.
        </div>
        <div v-else-if="selectedPlan && mode === 'change'" class="mt-2 text-xs text-slate-600 dark:text-slate-300">
          A new subscription cycle will be created when the payment is approved.
        </div>

        <div v-else class="mt-1">
          <input v-model="renewForm.subscription_plan_uuid" class="input font-mono"
                 placeholder="Paste subscription plan UUID" />
          <p class="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Plans list unavailable for this account. Enter any plan UUID to continue.
          </p>
        </div>

        <div v-if="changingPlan && plans.length" class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <button
            v-for="p in plans"
            :key="p.uuid"
            type="button"
            @click="pickPlan(p.uuid)"
            class="relative rounded-xl border p-4 text-left transition"
            :class="selectedPlanUuid === p.uuid
                    ? 'border-brand-500 ring-2 ring-brand-200 bg-white dark:bg-slate-900 shadow-sm'
                    : 'border-slate-200 bg-white hover:border-brand-300 hover:shadow-sm dark:border-slate-700 dark:bg-slate-900'"
          >
            <svg v-if="selectedPlanUuid === p.uuid"
                 viewBox="0 0 24 24" class="absolute right-2 top-2 h-4 w-4 text-brand-600"
                 fill="none" stroke="currentColor" stroke-width="3"
                 stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"/>
            </svg>
            <div class="flex flex-wrap items-center gap-2">
              <span class="rounded bg-brand-100 px-2 py-0.5 font-mono text-[10px] font-bold text-brand-700 dark:bg-brand-900/60 dark:text-brand-200">{{ p.code }}</span>
              <span v-if="p.uuid === subscription.current_subscription_plan_uuid" class="badge-success">Current</span>
            </div>
            <div class="mt-1 text-base font-bold text-slate-800 dark:text-slate-100">{{ p.name }}</div>
            <div class="mt-2 flex items-baseline gap-1">
              <span class="text-xl font-black text-slate-900 dark:text-slate-100">{{ money(p.price) }}</span>
              <span class="text-xs text-slate-500 dark:text-slate-400">
                / {{ p.days_duration }} day{{ p.days_duration === 1 ? '' : 's' }}
              </span>
            </div>
            <ul v-if="featuresToList(p.features).length" class="mt-3 space-y-1 text-xs text-slate-600 dark:text-slate-300">
              <li v-for="(f, i) in featuresToList(p.features)" :key="i" class="flex items-start gap-1.5">
                <svg viewBox="0 0 24 24" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" fill="none" stroke="currentColor" stroke-width="2.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                <span>{{ f }}</span>
              </li>
            </ul>
          </button>
        </div>
      </section>

      <!-- ② PayPal -->
      <section v-if="paypalEnabled && selectedPlanUuid"
               class="rounded-lg border border-brand-200 bg-brand-50/40 p-4 dark:border-brand-900/60 dark:bg-brand-900/20">
        <div class="flex items-start justify-between gap-3">
          <div>
            <div class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400">② Pay instantly</div>
            <div class="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              Skip the receipt upload — your subscription activates automatically as soon as PayPal confirms the payment.
              <span v-if="selectedPlan">
                You'll be charged <b>{{ money(selectedPlan.price) }}</b>
                for <b>{{ selectedPlan.name }}</b>.
              </span>
            </div>
          </div>
          <span class="rounded-full bg-brand-100 px-2 py-0.5 text-[10px] font-semibold text-brand-700 dark:bg-brand-900/60 dark:text-brand-200">
            Recommended
          </span>
        </div>
        <div ref="paypalContainerRef" class="mt-3 min-h-[3rem]"></div>
        <div v-if="paypalStatus"
             class="mt-2 rounded-md border px-3 py-2 text-xs"
             :class="paypalStatusTone === 'emerald' ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                      : paypalStatusTone === 'rose' ? 'border-rose-200 bg-rose-50 text-rose-800'
                      : 'border-slate-200 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'">
          {{ paypalStatus }}
        </div>
      </section>

      <div v-if="paypalEnabled && selectedPlanUuid" class="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <div class="h-px flex-1 bg-slate-200 dark:bg-slate-700"></div>
        <span>or submit a manual receipt</span>
        <div class="h-px flex-1 bg-slate-200 dark:bg-slate-700"></div>
      </div>

      <!-- ③ Receipt -->
      <section class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div class="text-[10px] font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 sm:col-span-2">③ Upload receipt</div>

        <div class="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-4">
          <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">Payment Instructions</div>

          <div class="mt-3 flex flex-col items-center">
            <div class="flex aspect-square w-40 items-center justify-center overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 sm:w-48">
              <transition name="fade" mode="out-in">
                <img v-if="qrImageForPayment" :key="qrImageForPayment"
                     :src="qrImageForPayment" class="h-full w-full object-contain" alt="Payment QR" />
                <div v-else class="p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  <svg viewBox="0 0 24 24" class="mx-auto h-10 w-10 text-slate-300" fill="none" stroke="currentColor" stroke-width="1.5"
                       stroke-linecap="round" stroke-linejoin="round">
                    <rect x="3" y="3" width="7" height="7" rx="1"/>
                    <rect x="14" y="3" width="7" height="7" rx="1"/>
                    <rect x="3" y="14" width="7" height="7" rx="1"/>
                    <path d="M14 14h3v3h-3zM17 17h4M14 20h3M20 14v7"/>
                  </svg>
                  <div class="mt-2">Payment QR</div>
                  <div class="text-[10px] text-slate-400 dark:text-slate-500">Select a plan first.</div>
                </div>
              </transition>
            </div>
            <div v-if="selectedPlan" class="mt-2 text-center">
              <div class="text-[10px] font-semibold uppercase tracking-widest text-slate-500 dark:text-slate-400">Scan for</div>
              <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">{{ selectedPlan.name }}</div>
              <div class="font-mono text-[10px] text-slate-500 dark:text-slate-400">{{ selectedPlan.code }} · {{ money(selectedPlan.price) }}</div>
            </div>
          </div>

          <div class="mt-4 space-y-3 text-sm">
            <ol class="list-inside list-decimal space-y-1 text-slate-700 dark:text-slate-200">
              <li>Confirm your plan above.</li>
              <li>Scan the QR using your payment app.</li>
              <li>Take a screenshot of the confirmation page (must show reference number).</li>
              <li>Fill in the fields on the right and upload the screenshot. Platform will approve within 1–2 business days.</li>
            </ol>
            <div v-if="selectedPlan?.account_type || selectedPlan?.account_name || selectedPlan?.account_number"
                 class="rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 text-xs">
              <div class="font-semibold text-slate-700 dark:text-slate-200">
                {{ selectedPlan.account_type
                   ? `Pay via ${accountTypeLabel(selectedPlan.account_type)}`
                   : 'Payee account' }}
              </div>
              <div class="mt-1 text-slate-600 dark:text-slate-300">
                <b v-if="selectedPlan.account_name">{{ selectedPlan.account_name }}</b>
                <br v-if="selectedPlan.account_name" />
                <template v-if="selectedPlan.account_number">
                  Account No.:
                  <span class="font-mono">{{ selectedPlan.account_number }}</span>
                </template>
              </div>
            </div>
          </div>
        </div>

        <div class="space-y-4">
          <div>
            <label class="label">Receipt image *</label>
            <div class="flex items-start gap-3">
              <div class="relative flex h-28 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed border-slate-300 bg-slate-50 dark:border-slate-700 dark:bg-slate-800">
                <img v-if="renewFileUrl" :src="renewFileUrl" class="h-full w-full object-contain" />
                <div v-else class="text-center text-[10px] text-slate-500 dark:text-slate-400 px-1">Upload a screenshot</div>
                <div v-if="extractionBusy"
                     class="absolute inset-0 flex items-center justify-center bg-white/70 dark:bg-slate-900/70 backdrop-blur-sm">
                  <svg viewBox="0 0 24 24" class="h-6 w-6 animate-spin text-brand-600" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M21 12a9 9 0 11-6.219-8.56"/>
                  </svg>
                </div>
              </div>
              <div class="flex flex-col gap-2">
                <label class="btn-secondary cursor-pointer !text-xs">
                  {{ renewFile ? 'Replace image' : 'Choose image' }}
                  <input id="renew-receipt-input" type="file" accept="image/*" class="hidden" @change="onReceiptPick" />
                </label>
                <button v-if="renewFile" type="button" class="btn-ghost !text-xs" @click="discardReceiptPick">Discard</button>
                <p class="text-[11px] text-slate-500 dark:text-slate-400">
                  JPG/PNG/WebP, up to 10 MB. We'll try to auto-fill the fields below from the image.
                </p>
              </div>
            </div>

            <div v-if="extractionMessage"
                 class="mt-2 rounded-md border px-3 py-2 text-xs"
                 :class="extractionTone === 'emerald' ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : extractionTone === 'rose' ? 'border-rose-200 bg-rose-50 text-rose-800'
                          : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'">
              <div class="flex items-start gap-2">
                <svg v-if="extractionBusy" viewBox="0 0 24 24" class="mt-0.5 h-3.5 w-3.5 animate-spin shrink-0" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 12a9 9 0 11-6.219-8.56"/>
                </svg>
                <svg v-else-if="extractionTone === 'emerald'" viewBox="0 0 24 24" class="mt-0.5 h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.5"
                     stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                <span>{{ extractionMessage }}</span>
              </div>
            </div>
          </div>

          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div class="sm:col-span-2">
              <label class="label">Amount paid *</label>
              <div class="relative">
                <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500 dark:text-slate-400">₱</span>
                <input v-model.number="renewForm.amount_paid" type="number" min="0" step="0.01"
                       class="input pl-7 font-mono" placeholder="0.00" required />
              </div>
            </div>
            <div>
              <label class="label">Payment method</label>
              <select v-model="renewForm.payment_method" class="input">
                <option v-for="m in PAYMENT_METHODS" :key="m.value" :value="m.value">{{ m.label }}</option>
              </select>
            </div>
            <div>
              <label class="label">Method name</label>
              <input v-model="renewForm.payment_method_name" class="input" placeholder="e.g. GCash, BDO Online" />
            </div>
            <div>
              <label class="label">Reference number</label>
              <input v-model="renewForm.payment_reference_number" class="input font-mono" placeholder="Shown on your receipt" />
            </div>
            <div>
              <label class="label">Payee account number</label>
              <input v-model="renewForm.payee_account_number" class="input font-mono" placeholder="Account you paid to" />
            </div>
            <div class="sm:col-span-2">
              <label class="label">Payment date &amp; time</label>
              <input v-model="renewForm.payment_datetime" type="datetime-local" class="input" />
            </div>
          </div>
        </div>
      </section>

      <div v-if="renewError" class="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
        {{ renewError }}
      </div>
    </form>

    <template #footer>
      <button type="button" class="btn-secondary" @click="close">Cancel</button>
      <button v-if="canSubmit"
              type="button"
              class="btn-primary"
              :disabled="renewSaving || extractionBusy"
              @click="submitRenewal">
        {{ renewSaving ? 'Submitting…' : 'Submit for review' }}
      </button>
    </template>
  </Modal>
</template>
