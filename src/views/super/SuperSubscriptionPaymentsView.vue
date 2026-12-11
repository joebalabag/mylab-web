<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as paymentsApi from '../../api/tenantSubscriptionPayments'
import * as tenantsApi  from '../../api/tenants'
import * as aiExtractionApi from '../../api/aiExtraction'
import { usePlansStore } from '../../stores/plans'
import Modal from '../../components/Modal.vue'
import ConfirmDialog from '../../components/ConfirmDialog.vue'
import EmptyState from '../../components/EmptyState.vue'
import SkeletonRows from '../../components/SkeletonRows.vue'
import TenantMultiSelect from '../../components/subscription/TenantMultiSelect.vue'
import { assetUrl } from '../../api/client'
import { money, formatDate, formatDateTime } from '../../utils/format'

// Local calendar day — toISOString slices the UTC date, which shows
// yesterday's date after midnight in +08:00 timezones.
function _localISO(d) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
// Inverse of _localISO: parse a 'YYYY-MM-DD' as local midnight. `new Date(s)`
// on a date-only string parses as UTC (per spec), which skews comparisons
// against local-time dates by the TZ offset — 8h in Manila.
function _parseLocalISODate(s) {
  const [y, m, d] = String(s).split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1)
}
function daysAgoISO(days) {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return _localISO(d)
}
function todayISO() {
  return _localISO(new Date())
}

// Convert the API's ISO datetime (with tz offset) to the datetime-local input
// format ("YYYY-MM-DDTHH:mm"), interpreting in local time.
function toDatetimeLocal(iso) {
  if (!iso) return ''
  const d = new Date(String(iso))
  if (isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
         `T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// Convert a datetime-local value ("YYYY-MM-DDTHH:mm") back to an ISO 8601
// string that includes seconds and the browser's local timezone offset.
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

const PAYMENT_METHODS = [
  { value: 'ewallet',       label: 'E-Wallet (GCash / Maya / PayPal)' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'cash',          label: 'Cash / Over-the-counter' },
  { value: 'card',          label: 'Credit / Debit Card' },
  { value: 'other',         label: 'Other' }
]

/* ─── Tenant picker (shared for the history filter) ─── */
const tenants        = ref([])
const tenantsLoading = ref(false)
const tenantsError   = ref('')
async function loadTenants() {
  tenantsLoading.value = true
  tenantsError.value = ''
  try {
    const res = await tenantsApi.listTenants({ page_size: 500 })
    tenants.value = Array.isArray(res?.results) ? res.results : []
  } catch (e) {
    tenantsError.value = e?.message || 'Failed to load tenants'
  } finally {
    tenantsLoading.value = false
  }
}
const tenantsByUuid = computed(() => {
  const m = {}
  for (const t of tenants.value) m[t.uuid] = t
  return m
})
function tenantLabel(uuid) {
  const t = tenantsByUuid.value[uuid]
  if (!t) return uuid ? `Tenant ${String(uuid).slice(0, 8)}…` : '—'
  return t.display_name || t.store_code || uuid
}

/* ─── Subscription-plan catalog (used to resolve each tenant's current plan
       for renewal previews in the Record Payment modal) ─── */
const plans = usePlansStore()

/* ─── Section 1 — All pending payments (across every tenant) ─── */
const pendingRows    = ref([])
const pendingLoading = ref(false)
// Auto-expand when there's data, auto-collapse when the list is empty.
// Manual toggles by the user stay in effect until the row count crosses zero.
const pendingOpen = ref(false)
watch(() => pendingRows.value.length, (n) => { pendingOpen.value = n > 0 }, { immediate: true })
const pendingError   = ref('')
async function loadPending() {
  pendingLoading.value = true
  pendingError.value = ''
  try {
    const res = await paymentsApi.listPayments({
      payment_status: 'pending',
      page_size: 200
    })
    pendingRows.value = Array.isArray(res?.results) ? res.results : []
  } catch (e) {
    pendingError.value = e?.message || 'Failed to load pending payments'
  } finally {
    pendingLoading.value = false
  }
}

/* ─── Section 2 — History with filters (defaults: last 30 days · all tenants · approved) ─── */
const tenantScope   = ref('all')             // 'all' | 'specific'
const tenantUuid    = ref('')
const statusFilter  = ref('approved')
const search        = ref('')
const dateFrom      = ref(daysAgoISO(30))
const dateTo        = ref(todayISO())

const historyRows    = ref([])
const historyLoading = ref(false)
const historyError   = ref('')
async function loadHistory() {
  historyLoading.value = true
  historyError.value = ''
  try {
    const filters = {
      payment_status: statusFilter.value || undefined,
      keywords:       search.value.trim() || undefined,
      date_from:      dateFrom.value || undefined,
      date_to:        dateTo.value || undefined,
      page_size:      200
    }
    if (tenantScope.value === 'specific') {
      if (!tenantUuid.value) {
        historyRows.value = []
        historyError.value = 'Pick a tenant to filter by.'
        return
      }
      filters.tenant_uuid = tenantUuid.value
    }
    const res = await paymentsApi.listPayments(filters)
    historyRows.value = Array.isArray(res?.results) ? res.results : []
  } catch (e) {
    historyError.value = e?.message || 'Failed to load payments'
  } finally {
    historyLoading.value = false
  }
}

onMounted(async () => {
  await loadTenants()
  // Plans catalog is needed by the Record Payment modal's renewal preview
  // (planForTenant resolves each tenant's current plan for its days_duration).
  // Best-effort — a failure here only means previews show "—" until reload.
  plans.fetchAll({ status: ['active'] }).catch(() => {})
  await Promise.all([loadPending(), loadHistory()])
})

onBeforeUnmount(() => {
  if (recordFileUrl.value) URL.revokeObjectURL(recordFileUrl.value)
})

let searchTimer = null
watch(search, () => {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(loadHistory, 300)
})
watch([statusFilter, dateFrom, dateTo], loadHistory)
watch(tenantScope, (v) => {
  if (v === 'all') tenantUuid.value = ''
  loadHistory()
})
watch(tenantUuid, () => {
  if (tenantScope.value === 'specific') loadHistory()
})

/* ─── Summary counts ─── */
const pendingCount = computed(() => pendingRows.value.length)
const historyCounts = computed(() => {
  const c = { total: historyRows.value.length, pending: 0, approved: 0, rejected: 0, voided: 0, amount: 0 }
  for (const p of historyRows.value) {
    if (p.payment_status === 'approved') { c.approved++; c.amount += Number(p.amount_paid) || 0 }
    else if (p.payment_status === 'rejected') c.rejected++
    else if (p.payment_status === 'voided') c.voided++
    else c.pending++
  }
  return c
})

/* ─── Toast ─── */
const flashMsg  = ref('')
const flashTone = ref('emerald')
let flashTimer = null
function flash(msg, tone = 'emerald') {
  flashMsg.value = msg
  flashTone.value = tone
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = setTimeout(() => (flashMsg.value = ''), 2500)
}

/* ─── Record Payment modal — admin logs an off-platform tenant payment ─── */
const recordShow     = ref(false)
const recordSaving   = ref(false)
const recordError    = ref('')

function emptyRecordForm() {
  return {
    total_amount_paid: '',
    payment_reference_number: '',
    payee_account_number: '',
    payment_method: 'ewallet',
    payment_method_name: 'GCash',
    payment_datetime: toDatetimeLocal(new Date().toISOString())
  }
}
const recordForm = ref(emptyRecordForm())

// Multi-tenant state. N=1 is the degenerate case: allocations is a 1-element
// array, Zone 2 (per-tenant table) stays hidden, overrides live in Zone 1
// exactly as they did before.
const selectedTenants    = ref([])      // string[] of tenant uuids, in admin's pick order
const allocations        = ref([])      // Array<{ tenant_uuid, amount_paid, override_enabled, subscription_end }>
const splitIsCustom      = ref(false)   // flipped by any manual edit in Zone 2
const totalIsDirty       = ref(false)   // flipped when admin edits total manually
const blockingTenantUuid = ref('')      // highlights a row after a server error

function emptyAllocation(tenant_uuid) {
  const t = tenantsByUuid.value[tenant_uuid]
  const defaultAmount = Number(t?.current_subscription_plan_amount) || 0
  return {
    tenant_uuid,
    amount_paid: defaultAmount,
    override_enabled: false,
    subscription_end: '',           // v2 — end-date-only
  }
}

// Receipt + AI extraction state. Mirrors the pattern in SubscriptionView.vue.
const recordFile              = ref(null)
const recordFileUrl           = ref('')
const recordExtractionBusy    = ref(false)
const recordExtractionMessage = ref('')
const recordExtractionTone    = ref('slate')  // 'emerald' | 'slate' | 'rose'
const recordExtractedFields   = ref([])
const recordExtractedFileUrl  = ref('')
const recordExtractionPayload = ref(null)

function openRecord() {
  recordForm.value = emptyRecordForm()
  selectedTenants.value = []
  allocations.value = []
  splitIsCustom.value = false
  totalIsDirty.value = false
  blockingTenantUuid.value = ''
  recordError.value = ''
  discardRecordReceiptPick()
  recordShow.value = true
}
function closeRecord() {
  recordShow.value = false
  recordError.value = ''
  recordForm.value = emptyRecordForm()
  selectedTenants.value = []
  allocations.value = []
  splitIsCustom.value = false
  totalIsDirty.value = false
  blockingTenantUuid.value = ''
  discardRecordReceiptPick()
}

async function runRecordExtraction(file) {
  recordExtractionBusy.value = true
  recordExtractionMessage.value = 'Reading receipt…'
  recordExtractionTone.value = 'slate'
  recordExtractedFields.value = []
  recordExtractedFileUrl.value = ''
  recordExtractionPayload.value = null
  try {
    const res = await aiExtractionApi.extractReceipt(file)
    recordExtractedFileUrl.value = res?.file_url || ''
    recordExtractionPayload.value = res?.extraction || null
    const x = res?.extraction || null
    if (!x) {
      recordExtractionTone.value = 'slate'
      recordExtractionMessage.value = recordExtractedFileUrl.value
        ? 'Receipt uploaded, but no fields could be read. Fill them in manually.'
        : 'No fields could be read from the image. Fill them in manually.'
      return
    }
    const filled = []
    if (x.payment_reference_number) {
      recordForm.value.payment_reference_number = x.payment_reference_number
      filled.push('reference number')
    }
    if (x.payee_account_number) {
      recordForm.value.payee_account_number = x.payee_account_number
      filled.push('payee account')
    }
    if (x.payment_method) {
      recordForm.value.payment_method = x.payment_method
      filled.push('method')
    }
    if (x.payment_method_name) {
      recordForm.value.payment_method_name = x.payment_method_name
      filled.push('method name')
    }
    if (x.payment_datetime) {
      const dt = toDatetimeLocal(x.payment_datetime)
      if (dt) {
        recordForm.value.payment_datetime = dt
        filled.push('date & time')
      }
    }
    if (x.amount_paid != null) {
      recordForm.value.total_amount_paid = Number(x.amount_paid) || recordForm.value.total_amount_paid
      filled.push('amount paid')
    }
    recordExtractedFields.value = filled
    if (filled.length) {
      recordExtractionTone.value = 'emerald'
      const conf = x.confidence != null ? ` (confidence ${Math.round(Number(x.confidence) * 100)}%)` : ''
      recordExtractionMessage.value = `Auto-filled ${filled.join(', ')}${conf}. Double-check before submitting.`
    } else {
      recordExtractionMessage.value = 'Image processed, but no known fields matched. Fill them in manually.'
    }
  } catch (e) {
    recordExtractionTone.value = 'rose'
    recordExtractionMessage.value = e?.message || 'Extraction failed. You can still fill the fields manually.'
  } finally {
    recordExtractionBusy.value = false
  }
}

function onRecordReceiptPick(e) {
  const file = e.target.files?.[0]
  if (!file) return
  recordFile.value = file
  if (recordFileUrl.value) URL.revokeObjectURL(recordFileUrl.value)
  recordFileUrl.value = URL.createObjectURL(file)
  runRecordExtraction(file)
}
function discardRecordReceiptPick() {
  recordFile.value = null
  if (recordFileUrl.value) URL.revokeObjectURL(recordFileUrl.value)
  recordFileUrl.value = ''
  const el = document.getElementById('record-receipt-input')
  if (el) el.value = ''
  recordExtractionMessage.value = ''
  recordExtractedFields.value = []
  recordExtractedFileUrl.value = ''
  recordExtractionPayload.value = null
}

// Each selected tenant's current plan, resolved from plans.items.
// Returns null when the tenant has no current plan (shouldn't happen for
// selected tenants — the multi-select filters those out — but defensive).
function planForTenant(tenant_uuid) {
  const t = tenantsByUuid.value[tenant_uuid]
  if (!t?.current_subscription_plan_uuid) return null
  return plans.items.find(p => p.uuid === t.current_subscription_plan_uuid) || null
}

// The grandfathered price stored on the tenant snapshot. This is what the
// tenant actually pays on renewal (not the current plan catalog price).
function grandfatheredAmountForTenant(tenant_uuid) {
  const t = tenantsByUuid.value[tenant_uuid]
  return Number(t?.current_subscription_plan_amount) || 0
}

// "No current plan" predicate for the TenantMultiSelect disabled rows.
function tenantHasNoPlan(t) {
  return !t?.current_subscription_plan_uuid
}

// Default amounts: per-tenant grandfathered price. The natural total is their
// sum. If the admin edits the total to a different value, scale each row
// proportionally so the relative mix across tenants is preserved.
function splitByGrandfathered(tenants, total) {
  const defaults = tenants.map(uuid => grandfatheredAmountForTenant(uuid))
  const naturalTotal = defaults.reduce((a, b) => a + b, 0)
  if (!(Number(total) > 0) || naturalTotal === 0) return defaults
  const scale = Number(total) / naturalTotal
  // Scale, round to cents, absorb 1-cent drift into the last row.
  const scaledCents = defaults.map(a => Math.round(a * scale * 100))
  const totalCents = Math.round(Number(total) * 100)
  const drift = totalCents - scaledCents.reduce((a, b) => a + b, 0)
  scaledCents[scaledCents.length - 1] += drift
  return scaledCents.map(c => c / 100)
}

function resetToPlanAmounts() {
  if (!allocations.value.length) return
  // Reset the total AND per-row amounts to the grandfathered defaults.
  const defaults = allocations.value.map(a => grandfatheredAmountForTenant(a.tenant_uuid))
  const naturalTotal = defaults.reduce((a, b) => a + b, 0)
  recordForm.value.total_amount_paid = naturalTotal
  for (let i = 0; i < allocations.value.length; i++) {
    allocations.value[i].amount_paid = defaults[i]
  }
  splitIsCustom.value = false
  totalIsDirty.value = false
}

// When the admin toggles "Override" ON for a row and the date is blank, fill
// it with the default renewal expiry: max(now, current_expiry) + plan.days_duration.
// If the row already has a date (admin un-checked then re-checked, or manually
// edited), leave it alone. Un-checking does NOT clear the date — admin's work
// is sticky.
function onOverrideToggle(alloc) {
  if (!alloc.override_enabled) return
  if (alloc.subscription_end) return
  const t = tenantsByUuid.value[alloc.tenant_uuid]
  const plan = planForTenant(alloc.tenant_uuid)
  if (!t || !plan) return
  const days = Number(plan.days_duration) || 0
  if (!(days > 0)) return
  const now = new Date()
  const curExpiry = t.current_subscription_expiry
    ? new Date(String(t.current_subscription_expiry).replace(' ', 'T'))
    : null
  const baseMs = (curExpiry && curExpiry.getTime() > now.getTime())
    ? curExpiry.getTime()
    : now.getTime()
  const d = new Date(baseMs)
  d.setDate(d.getDate() + days)
  alloc.subscription_end = _localISO(d)
}

// Per-tenant preview for the Record Payment modal.
//
// v2.1 semantics (see spec):
//   - No override: this payment does NOT change the tenant's expiry. Preview
//     shows current expiry + remaining days — a status line, not a projection.
//   - Override enabled and end provided: the renewed cycle ends on that date.
//     Preview shows current state AND the new expiry + days added vs. current
//     expiry (or days added vs. today, if already expired).
function previewForTenant(tenant_uuid) {
  const t = tenantsByUuid.value[tenant_uuid]
  const plan = planForTenant(tenant_uuid)
  if (!t || !plan) return null

  const now = new Date()
  const curExpiry = t.current_subscription_expiry
    ? new Date(String(t.current_subscription_expiry).replace(' ', 'T'))
    : null
  const daysRemaining = curExpiry
    ? Math.ceil((curExpiry.getTime() - now.getTime()) / 86_400_000)
    : null

  const alloc = allocations.value.find(a => a.tenant_uuid === tenant_uuid)
  const hasOverride = !!alloc?.override_enabled

  const base = {
    mode: 'logged',                 // no expiry change
    current_expiry: curExpiry,
    days_remaining: daysRemaining,
    is_expired: daysRemaining != null && daysRemaining < 0,
    new_expiry: null,
    days_added: null,
    override: false,
    invalid: false,
  }

  if (!hasOverride || !alloc.subscription_end) {
    // Admin didn't set an override OR hasn't filled the date yet.
    // The override toggle alone does NOT alter the preview — only a filled date does.
    return { ...base, override: hasOverride }
  }

  const newExpiry = _parseLocalISODate(alloc.subscription_end)
  // Baseline for "days added": the later of today and current expiry — matches
  // how the backend will compute the validity window.
  const baseMs = (curExpiry && curExpiry.getTime() > now.getTime())
    ? curExpiry.getTime()
    : now.getTime()
  const invalid = !(newExpiry.getTime() > baseMs)
  const daysAdded = invalid
    ? null
    : Math.round((newExpiry.getTime() - baseMs) / 86_400_000)

  return {
    ...base,
    mode: 'renewed',
    new_expiry: newExpiry,
    days_added: daysAdded,
    override: true,
    invalid,
  }
}

// Running-sum display for Zone 2.
const allocationsTotalDisplay = computed(() => {
  return allocations.value.reduce((acc, a) => acc + (Number(a.amount_paid) || 0), 0)
})
const allocationsMatchesTotal = computed(() => {
  const sumCents   = allocations.value.reduce((acc, a) => acc + Math.round((Number(a.amount_paid) || 0) * 100), 0)
  const totalCents = Math.round(Number(recordForm.value.total_amount_paid || 0) * 100)
  return Math.abs(sumCents - totalCents) <= 1
})

// Watcher: keep `allocations` in sync with `selectedTenants`.
watch(selectedTenants, (next) => {
  const existingByTenant = new Map(allocations.value.map(a => [a.tenant_uuid, a]))
  const rebuilt = []
  for (const uuid of next) {
    rebuilt.push(existingByTenant.has(uuid) ? existingByTenant.get(uuid) : emptyAllocation(uuid))
  }
  allocations.value = rebuilt

  if (allocations.value.length === 0) return

  // Set the natural total whenever the user hasn't manually edited it.
  if (!totalIsDirty.value) {
    const naturalTotal = allocations.value.reduce(
      (acc, a) => acc + grandfatheredAmountForTenant(a.tenant_uuid), 0
    )
    recordForm.value.total_amount_paid = naturalTotal
  }
  if (!splitIsCustom.value) {
    const shares = splitByGrandfathered(
      allocations.value.map(a => a.tenant_uuid),
      recordForm.value.total_amount_paid,
    )
    for (let i = 0; i < allocations.value.length; i++) {
      allocations.value[i].amount_paid = shares[i]
    }
  }
}, { deep: false })

// Watcher: when total changes, re-split proportionally unless custom.
watch(() => recordForm.value.total_amount_paid, () => {
  if (splitIsCustom.value || allocations.value.length === 0) return
  const shares = splitByGrandfathered(
    allocations.value.map(a => a.tenant_uuid),
    recordForm.value.total_amount_paid,
  )
  for (let i = 0; i < allocations.value.length; i++) {
    allocations.value[i].amount_paid = shares[i]
  }
})

async function submitRecord() {
  recordError.value = ''
  blockingTenantUuid.value = ''

  // Client-side validation (mirrors spec §9).
  if (!selectedTenants.value.length) {
    recordError.value = 'Pick at least one tenant.'
    return
  }
  const total = Number(recordForm.value.total_amount_paid)
  if (!(total >= 0)) {
    recordError.value = 'Enter the total amount paid.'
    return
  }
  if (recordExtractionBusy.value) {
    recordError.value = 'Wait for the receipt to finish processing.'
    return
  }
  if (recordFile.value && !recordExtractedFileUrl.value) {
    recordError.value = 'Receipt upload didn\'t complete. Re-pick the image or discard it.'
    return
  }
  // Allocations.
  const sumCents = allocations.value.reduce((acc, a) => acc + Math.round(Number(a.amount_paid || 0) * 100), 0)
  const totalCents = Math.round(total * 100)
  if (Math.abs(sumCents - totalCents) > 1) {
    recordError.value = `Allocations sum (${(sumCents / 100).toFixed(2)}) must equal total (${total.toFixed(2)}).`
    return
  }
  for (const a of allocations.value) {
    if (!(Number(a.amount_paid) >= 0)) {
      recordError.value = 'Each allocation must be a non-negative amount.'
      blockingTenantUuid.value = a.tenant_uuid
      return
    }
    if (a.override_enabled) {
      if (!a.subscription_end) {
        recordError.value = `Fill the override expiry for ${tenantLabel(a.tenant_uuid)}, or turn the override off.`
        blockingTenantUuid.value = a.tenant_uuid
        return
      }
      const preview = previewForTenant(a.tenant_uuid)
      if (preview?.invalid) {
        recordError.value = `Override expiry for ${tenantLabel(a.tenant_uuid)} must be after its current expiry (or today if already expired).`
        blockingTenantUuid.value = a.tenant_uuid
        return
      }
    }
  }

  recordSaving.value = true
  try {
    const payload = {
      tenant_uuids: selectedTenants.value.slice(),
      allocations: allocations.value.map(a => ({
        tenant_uuid: a.tenant_uuid,
        amount_paid: Number(a.amount_paid) || 0,
        subscription_end: a.override_enabled ? a.subscription_end : undefined,
      })),
      total_amount_paid: Number(recordForm.value.total_amount_paid) || 0,
      payment_attachment_url: recordExtractedFileUrl.value || undefined,
      payment_reference_number: recordForm.value.payment_reference_number || undefined,
      payee_account_number: recordForm.value.payee_account_number || undefined,
      payment_method: recordForm.value.payment_method || undefined,
      payment_method_name: recordForm.value.payment_method_name || undefined,
      payment_datetime: fromDatetimeLocal(recordForm.value.payment_datetime),
      ai_extraction: recordExtractionPayload.value || undefined,
    }
    const result = await paymentsApi.recordGroupPayment(payload)
    const n = result?.results?.length ?? selectedTenants.value.length
    flash(n === 1 ? 'Payment recorded ✓' : `Payment recorded for ${n} tenants ✓`)
    closeRecord()
    await Promise.all([loadPending(), loadHistory()])
  } catch (e) {
    // Expect blocking_tenant_uuid + reason from the error payload.
    // client.js attaches the full payload as err.payload (see src/api/client.js:113).
    const errBody = e?.payload || {}
    if (errBody.blocking_tenant_uuid) {
      blockingTenantUuid.value = errBody.blocking_tenant_uuid
    }
    const reason = errBody.reason ? ` (${errBody.reason})` : ''
    recordError.value = `Payment recording failed${reason} — ${e?.message || 'unknown error'}. No tenants were charged.`
  } finally {
    recordSaving.value = false
  }
}

/* ─── View modal (details, approve, reject) — shared by both sections ─── */
const detail        = ref(null)
const detailShow    = ref(false)
const detailLoading = ref(false)
const detailError   = ref('')

const siblings        = ref([])
const siblingsOpen    = ref(false)
const siblingsLoading = ref(false)

async function loadSiblings(groupUuid) {
  siblings.value = []
  siblingsOpen.value = false
  if (!groupUuid) return
  siblingsLoading.value = true
  try {
    // Reuse the dashboard list and filter client-side by payment_group_uuid.
    // A group is at most 50 rows; page_size=200 is plenty.
    const res = await paymentsApi.listPayments({ page_size: 200 })
    const all = Array.isArray(res?.results) ? res.results : []
    siblings.value = all.filter(p => p.payment_group_uuid === groupUuid)
  } catch {
    siblings.value = []
  } finally {
    siblingsLoading.value = false
  }
}

async function openView(p) {
  detailShow.value  = true
  detailError.value = ''
  detail.value      = p
  detailLoading.value = true
  try {
    const full = await paymentsApi.viewPayment(p.uuid)
    detail.value = full || p
    if (detail.value?.payment_group_uuid) {
      await loadSiblings(detail.value.payment_group_uuid)
    } else {
      siblings.value = []
    }
  } catch (e) {
    detailError.value = e?.message || 'Failed to load full payment record'
  } finally {
    detailLoading.value = false
  }
}
function closeView() {
  detailShow.value  = false
  detail.value      = null
  detailError.value = ''
  approveStart.value = ''
  approveEnd.value   = ''
  rejectReason.value = ''
  voidReason.value   = ''
  siblings.value = []
  siblingsOpen.value = false
}

const receiptZoom = ref(1)
const ZOOM_MIN = 0.5
const ZOOM_MAX = 4
const ZOOM_STEP = 0.25
function zoomIn()    { receiptZoom.value = Math.min(ZOOM_MAX, +(receiptZoom.value + ZOOM_STEP).toFixed(2)) }
function zoomOut()   { receiptZoom.value = Math.max(ZOOM_MIN, +(receiptZoom.value - ZOOM_STEP).toFixed(2)) }
function zoomReset() { receiptZoom.value = 1 }

const approveStart = ref('')
const approveEnd   = ref('')
const confirmApprove = ref({ show: false })
const acting = ref(false)

// Preview what applyApprovedPayment will do to the tenant's subscription if
// this `detail` payment is approved with the current approveStart/approveEnd
// overrides. Mirrors the backend logic so the super-admin sees the exact
// before/after in the approval modal.
const approvePreview = computed(() => {
  const p = detail.value
  if (!p) return null
  const tenant = tenantsByUuid.value[p.tenant_uuid] || null
  const now = new Date()
  const curExpiry = tenant?.current_subscription_expiry
    ? new Date(String(tenant.current_subscription_expiry).replace(' ', 'T'))
    : null
  const curStart = tenant?.current_subscription_start
    ? new Date(String(tenant.current_subscription_start).replace(' ', 'T'))
    : null
  const hasActive = !!curExpiry && !isNaN(curExpiry.getTime()) && curExpiry > now
  const days = Number(p.subscription_days) || 0

  // Renewal — grandfathered extension in place.
  if (p.payment_category === 'renewal') {
    const baseMs = (curExpiry && curExpiry.getTime() > now.getTime())
      ? curExpiry.getTime()
      : now.getTime()
    const end = new Date(baseMs)
    end.setDate(end.getDate() + days)
    return {
      mode: 'renewed',
      current: { plan_name: p.subscription_plan_name, start: curStart, expiry: curExpiry },
      next:    { plan_name: p.subscription_plan_name, start: curStart || now, expiry: end },
      extendDays: days,
      note: curExpiry && curExpiry.getTime() > now.getTime()
        ? `Current expiry will be pushed back by ${days} day${days === 1 ? '' : 's'}. No new history row.`
        : `Service will be reactivated for ${days} day${days === 1 ? '' : 's'} starting today. No new history row.`,
    }
  }

  // Change — override path.
  const hasOverride = !!(approveStart.value || approveEnd.value)
  if (hasOverride) {
    const start = approveStart.value
      ? new Date(approveStart.value)
      : (hasActive ? curExpiry : now)
    let end
    if (approveEnd.value) {
      end = new Date(approveEnd.value)
    } else {
      end = new Date(start)
      end.setDate(end.getDate() + days)
    }
    const mode = start.getTime() > now.getTime() ? 'scheduled' : 'immediate'
    return {
      mode,
      current: hasActive
        ? { plan_name: tenant?.current_subscription_plan_name || null, start: curStart, expiry: curExpiry }
        : null,
      next: { plan_name: p.subscription_plan_name, start, expiry: end },
      extendDays: Math.round((end.getTime() - start.getTime()) / 86_400_000),
      note: `Admin override: ${mode === 'scheduled' ? 'scheduled to activate on ' + start.toLocaleDateString() : 'activates immediately'}.`,
    }
  }

  // Change — no active plan (immediate).
  if (!hasActive) {
    const start = now
    const end = new Date(start)
    end.setDate(end.getDate() + days)
    return {
      mode: 'immediate',
      current: null,
      next: { plan_name: p.subscription_plan_name, start, expiry: end },
      extendDays: days,
      note: 'No active plan — new cycle will activate today.',
    }
  }

  // Change — near expiry (≤5 days) → scheduled.
  const daysToExpiry = Math.ceil((curExpiry.getTime() - now.getTime()) / 86_400_000)
  if (daysToExpiry <= 5) {
    const start = curExpiry
    const end = new Date(start)
    end.setDate(end.getDate() + days)
    return {
      mode: 'scheduled',
      current: { plan_name: tenant?.current_subscription_plan_name || null, start: curStart, expiry: curExpiry },
      next: { plan_name: p.subscription_plan_name, start, expiry: end },
      extendDays: days,
      note: `Current plan has ${daysToExpiry} day${daysToExpiry === 1 ? '' : 's'} left; new cycle will be scheduled to activate at expiry.`,
    }
  }

  // Change — far from expiry → auto-approve blocked (admin should override).
  return {
    mode: 'blocked',
    current: { plan_name: tenant?.current_subscription_plan_name || null, start: curStart, expiry: curExpiry },
    next: null,
    extendDays: 0,
    note: `Current plan still has ${daysToExpiry} day${daysToExpiry === 1 ? '' : 's'} remaining; the backend will reject auto-approval. Set an override start/end above to force approval.`,
  }
})

function askApprove() {
  if (approveStart.value && approveEnd.value && approveEnd.value <= approveStart.value) {
    flash('New expiry must be after the subscription start date.', 'rose')
    return
  }
  confirmApprove.value = { show: true }
}
async function doApprove() {
  if (!detail.value?.uuid) return
  acting.value = true
  try {
    await paymentsApi.approvePayment(detail.value.uuid, {
      subscription_start: approveStart.value || undefined,
      subscription_end:   approveEnd.value   || undefined
    })
    flash('Payment approved ✓')
    confirmApprove.value = { show: false }
    closeView()
    await Promise.all([loadPending(), loadHistory()])
  } catch (e) {
    flash(e?.message || 'Failed to approve payment', 'rose')
  } finally {
    acting.value = false
  }
}

const rejectReason = ref('')
const confirmReject = ref({ show: false })
function askReject() {
  if (!rejectReason.value.trim()) {
    flash('Please enter a rejection reason first.', 'rose')
    return
  }
  confirmReject.value = { show: true }
}
async function doReject() {
  if (!detail.value?.uuid) return
  acting.value = true
  try {
    await paymentsApi.rejectPayment(detail.value.uuid, rejectReason.value.trim())
    flash('Payment rejected ✓')
    confirmReject.value = { show: false }
    closeView()
    await Promise.all([loadPending(), loadHistory()])
  } catch (e) {
    flash(e?.message || 'Failed to reject payment', 'rose')
  } finally {
    acting.value = false
  }
}

const voidReason    = ref('')
const confirmVoid   = ref({ show: false })
function askVoid() {
  if (!voidReason.value.trim()) {
    flash('Please enter a reason for voiding first.', 'rose')
    return
  }
  confirmVoid.value = { show: true }
}
async function doVoid() {
  if (!detail.value?.uuid) return
  acting.value = true
  try {
    await paymentsApi.voidPayment(detail.value.uuid, voidReason.value.trim())
    flash('Payment voided ✓')
    confirmVoid.value = { show: false }
    closeView()
    await Promise.all([loadPending(), loadHistory()])
  } catch (e) {
    flash(e?.message || 'Failed to void payment', 'rose')
  } finally {
    acting.value = false
  }
}

function statusBadgeClass(s) {
  if (s === 'approved') return 'badge-success'
  if (s === 'rejected') return 'badge-danger'
  if (s === 'voided')   return 'badge-muted'
  return 'badge-warn'
}
function statusLabel(s) {
  if (s === 'approved') return 'Approved'
  if (s === 'rejected') return 'Rejected'
  if (s === 'voided')   return 'Voided'
  return 'Pending'
}

function resetHistoryFilters() {
  tenantScope.value  = 'all'
  tenantUuid.value   = ''
  statusFilter.value = 'approved'
  search.value       = ''
  dateFrom.value     = daysAgoISO(30)
  dateTo.value       = todayISO()
}

/* ─── Mobile-only collapsible history filters ─── */
// Six-column filter row is the tallest thing on this page on a phone. Hide it
// by default and let the user tap to expand. Tablet/desktop always show it
// inline. Same design as the ReportsView pattern.
const filtersOpen = ref(false)
const filtersSummary = computed(() => {
  const parts = []
  parts.push(tenantScope.value === 'specific'
    ? (tenantUuid.value ? tenantLabel(tenantUuid.value) : 'No tenant picked')
    : 'All tenants')
  parts.push(statusFilter.value ? statusLabel(statusFilter.value) : 'All statuses')
  parts.push(`${dateFrom.value} → ${dateTo.value}`)
  if (search.value.trim()) parts.push(`"${search.value.trim()}"`)
  return parts.join(' · ')
})
</script>

<template>
  <div class="flex h-full flex-col gap-4">
    <!-- Global toast -->
    <transition name="fade">
      <div v-if="flashMsg" class="rounded-md border px-4 py-2 text-sm"
           :class="flashTone === 'rose'
                   ? 'border-rose-100 bg-rose-50 text-rose-700'
                   : 'border-emerald-100 bg-emerald-50 text-emerald-700'">
        {{ flashMsg }}
      </div>
    </transition>

    <!-- ─── Section 1: Pending payments ─── -->
    <div class="card flex flex-col overflow-hidden">
      <div class="card-header">
        <button type="button"
                class="flex flex-1 items-center gap-2 text-left"
                :aria-expanded="pendingOpen"
                aria-controls="pending-payments-body"
                @click="pendingOpen = !pendingOpen">
          <svg viewBox="0 0 24 24" class="h-4 w-4 shrink-0 text-slate-500 transition-transform"
               :class="pendingOpen ? 'rotate-180' : ''"
               fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9"/>
          </svg>
          <div>
            <div class="flex items-center gap-2">
              <div class="text-sm font-semibold text-slate-800">Pending Payments</div>
              <span v-if="pendingCount > 0"
                    class="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white">
                {{ pendingCount }}
              </span>
            </div>
            <div class="text-xs text-slate-500">
              Every payment awaiting review, across all tenants.
              <span v-if="pendingLoading" class="ml-1 text-indigo-600">· loading…</span>
            </div>
          </div>
        </button>
        <button class="btn-primary !px-3 !text-xs" @click.stop="openRecord"
                title="Record a payment on behalf of a tenant (off-platform GCash, bank transfer, cash, etc.)">
          + Record payment
        </button>
        <button class="btn-secondary !px-3" @click.stop="loadPending" :disabled="pendingLoading" title="Refresh">
          <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10"/>
            <polyline points="1 20 1 14 7 14"/>
            <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
          </svg>
        </button>
      </div>

      <div v-if="pendingError && pendingOpen" class="border-b border-rose-100 bg-rose-50 px-4 py-2 text-sm text-rose-700">
        {{ pendingError }}
      </div>

      <div v-show="pendingOpen" id="pending-payments-body" class="max-h-[45vh] overflow-auto">
        <SkeletonRows v-if="pendingLoading && !pendingRows.length" :rows="4"
                      :columns="['lines','wide','bar','bar','pill','dot']" />
        <table v-else-if="pendingRows.length" class="table">
          <thead class="sticky top-0 z-10 bg-amber-50 shadow-[inset_0_-1px_0_theme(colors.amber.100)]">
            <tr>
              <th>Submitted</th>
              <th>Tenant</th>
              <th>Plan</th>
              <th class="text-right">Amount</th>
              <th>Method</th>
              <th>Reference</th>
              <th class="w-14 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in pendingRows" :key="p.uuid">
              <td class="whitespace-nowrap text-xs text-slate-600">{{ formatDateTime(p.created_at) }}</td>
              <td>
                <div class="flex items-center gap-1">
                  <span class="max-w-[16ch] truncate font-semibold text-slate-800">
                    {{ p.tenant_display_name || tenantLabel(p.tenant_uuid) }}
                  </span>
                  <span v-if="p.payment_group_uuid"
                        class="shrink-0 rounded bg-indigo-100 px-1 py-0 text-[9px] font-bold text-indigo-700"
                        title="Part of a multi-tenant group payment">
                    📎 Group
                  </span>
                </div>
                <div class="font-mono text-[10px] text-slate-500">{{ p.tenant_store_code || '' }}</div>
              </td>
              <td>
                <div class="flex items-start gap-1.5">
                  <span class="mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider"
                        :class="p.payment_category === 'renewal'
                                ? 'bg-slate-100 text-slate-700'
                                : 'bg-brand-100 text-brand-700'">
                    {{ p.payment_category === 'renewal' ? 'Renewal' : 'Change' }}
                  </span>
                  <div>
                    <div class="text-sm text-slate-800">{{ p.subscription_plan_name || p.subscription_plan_code || '—' }}</div>
                    <div class="font-mono text-[10px] text-slate-500">{{ p.subscription_plan_code }}</div>
                  </div>
                </div>
              </td>
              <td class="text-right font-semibold text-slate-800">
                {{ p.amount_paid != null ? money(p.amount_paid) : '—' }}
                <div v-if="p.amount_paid != null && Number(p.amount_paid) !== Number(p.subscription_plan_amount)"
                     class="text-[10px] font-normal"
                     :class="Number(p.amount_paid) < Number(p.subscription_plan_amount) ? 'text-rose-600' : 'text-emerald-600'">
                  {{ Number(p.amount_paid) < Number(p.subscription_plan_amount) ? 'Short' : 'Over' }}
                  by {{ money(Math.abs(Number(p.amount_paid) - Number(p.subscription_plan_amount))) }}
                </div>
              </td>
              <td class="text-xs">{{ p.payment_method_name || p.payment_method || '—' }}</td>
              <td class="font-mono text-[11px]">{{ p.payment_reference_number || '—' }}</td>
              <td class="text-right">
                <button type="button"
                        class="text-xs font-semibold text-indigo-600 hover:underline"
                        @click="openView(p)">
                  View / Review
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-else-if="!pendingLoading"
          title="No pending payments"
          message="All caught up — every submitted payment has been reviewed."
        />
      </div>
    </div>

    <!-- ─── Section 2: History with filters ─── -->
    <div class="card flex flex-1 min-h-0 flex-col overflow-hidden">
      <div class="card-header">
        <div>
          <div class="text-sm font-semibold text-slate-800">Payment History</div>
          <div class="text-xs text-slate-500">
            {{ historyCounts.total }} record{{ historyCounts.total === 1 ? '' : 's' }} shown
            · <span class="text-emerald-700">{{ historyCounts.approved }} approved</span>
            · <span class="text-rose-700">{{ historyCounts.rejected }} rejected</span>
            · <span class="text-amber-700">{{ historyCounts.pending }} pending</span>
            · <span class="text-slate-500">{{ historyCounts.voided }} voided</span>
            <span v-if="historyCounts.approved > 0"
                  class="ml-2 text-slate-700">Total approved: <b>{{ money(historyCounts.amount) }}</b></span>
            <span v-if="historyLoading" class="ml-1 text-indigo-600">· loading…</span>
          </div>
        </div>
        <div class="flex flex-wrap gap-2">
          <button class="btn-ghost !text-xs" @click="resetHistoryFilters" :disabled="historyLoading">
            Reset filters
          </button>
          <button class="btn-secondary !px-3" @click="loadHistory" :disabled="historyLoading" title="Refresh">
            <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
                 stroke-linecap="round" stroke-linejoin="round">
              <polyline points="23 4 23 10 17 10"/>
              <polyline points="1 20 1 14 7 14"/>
              <path d="M3.51 9a9 9 0 0114.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0020.49 15"/>
            </svg>
          </button>
        </div>
      </div>

      <!-- Mobile-only collapse toggle. sm:hidden so tablet/desktop always
           show the filter body inline. Matches the ReportsView pattern. -->
      <button
        type="button"
        class="flex w-full items-center justify-between border-b border-slate-100 bg-slate-50 px-4 py-2 text-left text-sm text-slate-700 sm:hidden"
        :aria-expanded="filtersOpen"
        aria-controls="history-filters-body"
        @click="filtersOpen = !filtersOpen"
      >
        <span class="flex min-w-0 items-center gap-2">
          <svg viewBox="0 0 24 24" class="h-4 w-4 shrink-0 text-slate-500" fill="none" stroke="currentColor" stroke-width="2"
               stroke-linecap="round" stroke-linejoin="round">
            <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>
          </svg>
          <b class="shrink-0">Filters</b>
          <span class="truncate text-xs font-normal text-slate-500">· {{ filtersSummary }}</span>
        </span>
        <svg viewBox="0 0 24 24"
             class="h-4 w-4 shrink-0 text-slate-500 transition-transform"
             :class="filtersOpen && 'rotate-180'"
             fill="none" stroke="currentColor" stroke-width="2"
             stroke-linecap="round" stroke-linejoin="round">
          <polyline points="6 9 12 15 18 9"/>
        </svg>
      </button>

      <!-- Filters -->
      <div
        id="history-filters-body"
        class="gap-2 border-b border-slate-100 p-4 grid-cols-1 sm:grid-cols-2 lg:grid-cols-6"
        :class="filtersOpen ? 'grid' : 'hidden sm:grid'"
      >
        <div class="lg:col-span-2">
          <label class="label">Tenant scope</label>
          <div class="flex gap-2">
            <label class="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm transition"
                   :class="tenantScope === 'all'
                           ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-700'
                           : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'">
              <input v-model="tenantScope" type="radio" value="all" class="sr-only" />
              All tenants
            </label>
            <label class="inline-flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm transition"
                   :class="tenantScope === 'specific'
                           ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-700'
                           : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300'">
              <input v-model="tenantScope" type="radio" value="specific" class="sr-only" />
              Specific tenant
            </label>
          </div>
        </div>

        <div class="lg:col-span-2">
          <label class="label">
            Tenant
            <span v-if="tenantScope === 'specific'" class="text-rose-500">*</span>
          </label>
          <select v-model="tenantUuid" class="input" :disabled="tenantScope !== 'specific' || tenantsLoading">
            <option value="">
              {{ tenantScope === 'specific'
                 ? (tenantsLoading ? 'Loading tenants…' : 'Choose a tenant…')
                 : 'All tenants' }}
            </option>
            <option v-for="t in tenants" :key="t.uuid" :value="t.uuid">
              {{ t.display_name || t.store_code }}<span v-if="t.store_code"> · {{ t.store_code }}</span>
            </option>
          </select>
          <p v-if="tenantsError" class="mt-1 text-[11px] text-rose-600">{{ tenantsError }}</p>
        </div>

        <div>
          <label class="label">Status</label>
          <select v-model="statusFilter" class="input">
            <option value="">All statuses</option>
            <option value="pending">Pending</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="voided">Voided</option>
          </select>
        </div>

        <div>
          <label class="label">Date from</label>
          <input v-model="dateFrom" type="date" class="input" />
        </div>

        <div class="sm:col-span-2 lg:col-span-5">
          <label class="label">Search</label>
          <input v-model="search" class="input"
                 placeholder="Reference #, method, payee account…" />
        </div>
        <div>
          <label class="label">Date to</label>
          <input v-model="dateTo" type="date" class="input" />
        </div>
      </div>

      <div v-if="historyError" class="border-b border-rose-100 bg-rose-50 px-4 py-2 text-sm text-rose-700">
        {{ historyError }}
      </div>

      <div class="min-h-0 flex-1 overflow-auto">
        <SkeletonRows v-if="historyLoading && !historyRows.length" :rows="6"
                      :columns="['lines','wide','bar','bar','pill','dot']" />
        <table v-else-if="historyRows.length" class="table">
          <thead class="sticky top-0 z-10 bg-slate-50 shadow-[inset_0_-1px_0_theme(colors.slate.100)]">
            <tr>
              <th>Submitted</th>
              <th>Tenant</th>
              <th>Plan</th>
              <th class="text-right">Amount</th>
              <th>Method</th>
              <th>Reference</th>
              <th>Status</th>
              <th class="w-14 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in historyRows" :key="p.uuid">
              <td class="whitespace-nowrap text-xs text-slate-600">{{ formatDateTime(p.created_at) }}</td>
              <td>
                <div class="flex items-center gap-1">
                  <span class="max-w-[16ch] truncate font-semibold text-slate-800">
                    {{ p.tenant_display_name || tenantLabel(p.tenant_uuid) }}
                  </span>
                  <span v-if="p.payment_group_uuid"
                        class="shrink-0 rounded bg-indigo-100 px-1 py-0 text-[9px] font-bold text-indigo-700"
                        title="Part of a multi-tenant group payment">
                    📎 Group
                  </span>
                </div>
                <div class="font-mono text-[10px] text-slate-500">{{ p.tenant_store_code || '' }}</div>
              </td>
              <td>
                <div class="flex items-start gap-1.5">
                  <span class="mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider"
                        :class="p.payment_category === 'renewal'
                                ? 'bg-slate-100 text-slate-700'
                                : 'bg-brand-100 text-brand-700'">
                    {{ p.payment_category === 'renewal' ? 'Renewal' : 'Change' }}
                  </span>
                  <div>
                    <div class="text-sm text-slate-800">{{ p.subscription_plan_name || p.subscription_plan_code || '—' }}</div>
                    <div class="font-mono text-[10px] text-slate-500">{{ p.subscription_plan_code }}</div>
                  </div>
                </div>
              </td>
              <td class="text-right font-semibold text-slate-800">
                {{ p.amount_paid != null ? money(p.amount_paid) : '—' }}
                <div v-if="p.amount_paid != null && Number(p.amount_paid) !== Number(p.subscription_plan_amount)"
                     class="text-[10px] font-normal"
                     :class="Number(p.amount_paid) < Number(p.subscription_plan_amount) ? 'text-rose-600' : 'text-emerald-600'">
                  {{ Number(p.amount_paid) < Number(p.subscription_plan_amount) ? 'Short' : 'Over' }}
                  by {{ money(Math.abs(Number(p.amount_paid) - Number(p.subscription_plan_amount))) }}
                </div>
              </td>
              <td class="text-xs">{{ p.payment_method_name || p.payment_method || '—' }}</td>
              <td class="font-mono text-[11px]">{{ p.payment_reference_number || '—' }}</td>
              <td>
                <span :class="statusBadgeClass(p.payment_status)"
                      :title="p.payment_status === 'rejected' ? (p.rejection_reason || '') : ''">
                  {{ statusLabel(p.payment_status) }}
                </span>
              </td>
              <td class="text-right">
                <button type="button"
                        class="text-xs font-semibold text-indigo-600 hover:underline"
                        @click="openView(p)">
                  View / Review
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-else-if="!historyLoading"
          title="No payments found"
          message="Adjust the filters — the defaults show approved payments from the last 30 days across all tenants."
        />
      </div>
    </div>

    <!-- View / Approve / Reject modal -->
    <Modal :show="detailShow"
           :title="detail ? `Payment · ${detail.subscription_plan_name || detail.subscription_plan_code || 'Subscription'}` : 'Payment'"
           size="xl"
           @close="closeView">
      <div v-if="detail" class="grid grid-cols-1 gap-5 md:grid-cols-2">
        <!-- LEFT: receipt image -->
        <div>
          <div class="mb-2 flex items-center justify-between">
            <label class="label !mb-0">Receipt</label>
            <div v-if="detail.payment_attachment_file" class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white p-1 shadow-sm">
              <button type="button" class="btn-icon !h-7 !w-7" :disabled="receiptZoom <= ZOOM_MIN"
                      title="Zoom out" @click="zoomOut">
                <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
                     stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="11" cy="11" r="7"/>
                  <line x1="8" y1="11" x2="14" y2="11"/>
                  <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
              </button>
              <div class="min-w-[3rem] px-2 text-center font-mono text-xs text-slate-700 select-none">
                {{ Math.round(receiptZoom * 100) }}%
              </div>
              <button type="button" class="btn-icon !h-7 !w-7" :disabled="receiptZoom >= ZOOM_MAX"
                      title="Zoom in" @click="zoomIn">
                <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
                     stroke-linecap="round" stroke-linejoin="round">
                  <circle cx="11" cy="11" r="7"/>
                  <line x1="8" y1="11" x2="14" y2="11"/>
                  <line x1="11" y1="8" x2="11" y2="14"/>
                  <line x1="21" y1="21" x2="16.65" y2="16.65"/>
                </svg>
              </button>
              <button type="button" class="btn-icon !h-7 !w-7" :disabled="receiptZoom === 1"
                      title="Reset zoom" @click="zoomReset">
                <svg viewBox="0 0 24 24" class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2"
                     stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="1 4 1 10 7 10"/>
                  <path d="M3.51 15a9 9 0 102.13-9.36L1 10"/>
                </svg>
              </button>
            </div>
          </div>
          <div class="max-h-[60vh] overflow-auto rounded-lg border border-slate-200 bg-slate-100">
            <div class="flex min-h-[40vh] items-center justify-center p-2">
              <img v-if="detail.payment_attachment_file" :src="assetUrl(detail.payment_attachment_file)"
                   :style="{ zoom: receiptZoom }"
                   class="max-h-[55vh] w-auto select-none object-contain" alt="Payment receipt" draggable="false" />
              <div v-else class="p-8 text-center text-xs text-slate-500">
                No receipt image attached.
              </div>
            </div>
          </div>
          <a v-if="detail.payment_attachment_file"
             :href="assetUrl(detail.payment_attachment_file)" target="_blank" rel="noopener"
             class="mt-2 inline-block text-xs font-semibold text-indigo-600 hover:underline">
            Open original in new tab
          </a>
        </div>

        <!-- RIGHT: details + approve/reject controls -->
        <div class="space-y-4">
          <div class="grid grid-cols-2 gap-3">
            <!-- Group chip + inline sibling list -->
            <div v-if="detail.payment_group_uuid"
                 class="col-span-2 rounded-lg border border-indigo-200 bg-indigo-50 p-3">
              <button type="button"
                      :aria-expanded="siblingsOpen"
                      class="flex w-full items-center justify-between gap-2 text-left"
                      @click="siblingsOpen = !siblingsOpen">
                <span class="text-xs font-semibold text-indigo-800">
                  📎 Part of a group of {{ siblings.length || '—' }}
                  <span v-if="siblingsLoading" class="ml-1 text-indigo-500">loading…</span>
                </span>
                <svg viewBox="0 0 24 24" class="h-4 w-4 text-indigo-600 transition-transform"
                     :class="siblingsOpen ? 'rotate-180' : ''"
                     fill="none" stroke="currentColor" stroke-width="2"
                     stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="6 9 12 15 18 9"/>
                </svg>
              </button>
              <ul v-if="siblingsOpen && siblings.length"
                  class="mt-2 space-y-1 border-t border-indigo-200 pt-2">
                <li v-for="s in siblings" :key="s.uuid"
                    class="flex items-center justify-between gap-2 text-xs"
                    :class="s.uuid === detail.uuid ? 'font-semibold text-indigo-900' : 'text-slate-700'">
                  <span class="min-w-0 flex-1 truncate">
                    {{ s.tenant_display_name || tenantLabel(s.tenant_uuid) }}
                  </span>
                  <span class="font-mono">{{ money(s.amount_paid) }}</span>
                  <span :class="statusBadgeClass(s.payment_status)" class="!text-[10px]">
                    {{ statusLabel(s.payment_status) }}
                  </span>
                  <button v-if="s.uuid !== detail.uuid" type="button"
                          class="text-[11px] font-semibold text-indigo-600 hover:underline"
                          :aria-label="`Open payment for ${s.tenant_display_name || tenantLabel(s.tenant_uuid)}`"
                          @click="openView(s)">
                    Open
                  </button>
                </li>
              </ul>
            </div>
            <div class="rounded-lg border border-slate-100 bg-slate-50 p-3">
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Tenant</div>
              <div class="mt-0.5 text-sm font-semibold text-slate-800">
                {{ detail.tenant_display_name || tenantLabel(detail.tenant_uuid) }}
              </div>
              <div class="font-mono text-[11px] text-slate-500">{{ detail.tenant_store_code || '' }}</div>
            </div>
            <div class="rounded-lg border border-slate-100 bg-slate-50 p-3">
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Status</div>
              <div class="mt-0.5">
                <span :class="statusBadgeClass(detail.payment_status)">{{ statusLabel(detail.payment_status) }}</span>
              </div>
              <div v-if="detail.payment_status === 'rejected' && detail.rejection_reason"
                   class="mt-1 text-[11px] text-rose-700">
                {{ detail.rejection_reason }}
              </div>
            </div>
            <div class="rounded-lg border border-slate-100 bg-slate-50 p-3">
              <div class="flex items-center justify-between gap-2">
                <div class="text-[10px] uppercase tracking-widest text-slate-500">Plan</div>
                <span class="rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider"
                      :class="detail.payment_category === 'renewal'
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-brand-100 text-brand-700'">
                  {{ detail.payment_category === 'renewal' ? 'Renewal' : 'Change' }}
                </span>
              </div>
              <div class="mt-0.5 text-sm font-semibold text-slate-800">
                {{ detail.subscription_plan_name || detail.subscription_plan_code || '—' }}
              </div>
              <div class="font-mono text-[11px] text-slate-500">{{ detail.subscription_plan_code }}</div>
              <div class="text-[11px] text-slate-500">
                {{ detail.subscription_days ? `${detail.subscription_days} days` : '' }}
                <span v-if="detail.subscription_plan_amount != null">
                  · {{ money(detail.subscription_plan_amount) }}
                </span>
              </div>
            </div>
            <div class="rounded-lg border border-slate-100 bg-slate-50 p-3">
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Amount paid</div>
              <div class="mt-0.5 text-lg font-black text-slate-900">
                {{ detail.amount_paid != null ? money(detail.amount_paid) : '—' }}
              </div>
              <div v-if="detail.amount_paid != null && Number(detail.amount_paid) !== Number(detail.subscription_plan_amount)"
                   class="text-[11px]"
                   :class="Number(detail.amount_paid) < Number(detail.subscription_plan_amount) ? 'text-rose-600' : 'text-emerald-600'">
                {{ Number(detail.amount_paid) < Number(detail.subscription_plan_amount) ? 'Short' : 'Over' }}
                by {{ money(Math.abs(Number(detail.amount_paid) - Number(detail.subscription_plan_amount))) }}
              </div>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Method</div>
              <div class="text-slate-800">{{ detail.payment_method_name || detail.payment_method || '—' }}</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Reference #</div>
              <div class="font-mono text-slate-800">{{ detail.payment_reference_number || '—' }}</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Payee account</div>
              <div class="font-mono text-slate-800">{{ detail.payee_account_number || '—' }}</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Paid at</div>
              <div class="text-slate-800">{{ formatDateTime(detail.payment_datetime) }}</div>
            </div>
            <div>
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Submitted</div>
              <div class="text-slate-800">{{ formatDateTime(detail.created_at) }}</div>
            </div>
            <div v-if="detail.reviewed_at">
              <div class="text-[10px] uppercase tracking-widest text-slate-500">Reviewed</div>
              <div class="text-slate-800">{{ formatDateTime(detail.reviewed_at) }}</div>
            </div>
          </div>

          <div v-if="detail.payment_status === 'pending'"
               class="space-y-3 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3">
            <div class="text-xs font-semibold text-slate-700">Review this payment</div>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label class="label">Subscription start (optional)</label>
                <input v-model="approveStart" type="date" class="input" />
                <p class="text-[11px] text-slate-500">
                  Blank = start today (or right after the current plan expires).
                </p>
              </div>
              <div>
                <label class="label">New expiry (optional)</label>
                <input v-model="approveEnd" type="date" class="input" />
                <p class="text-[11px] text-slate-500">
                  Blank = start + plan duration. Setting this bypasses the 5-day block.
                </p>
              </div>
            </div>

            <div>
              <label class="label">Rejection reason (required to reject)</label>
              <textarea v-model="rejectReason" rows="2" class="input"
                        placeholder="e.g. Receipt is illegible / reference # not found"></textarea>
            </div>

            <div class="flex flex-wrap justify-end gap-2">
              <button class="btn-danger" :disabled="acting" @click="askReject">Reject</button>
              <button class="btn-primary" :disabled="acting" @click="askApprove">Approve</button>
            </div>
          </div>
          <div v-else-if="detail.payment_status === 'approved'"
               class="space-y-3 rounded-lg border border-amber-100 bg-amber-50/40 p-3">
            <div class="flex items-center justify-between">
              <div class="text-xs font-semibold text-slate-700">Approved payment</div>
              <span class="text-[11px] text-slate-500">
                Voiding is book-keeping only — the active subscription is not rolled back.
              </span>
            </div>
            <div>
              <label class="label">Void reason (required to void)</label>
              <textarea v-model="voidReason" rows="2" class="input"
                        placeholder="e.g. Duplicate payment / recorded on the wrong tenant"></textarea>
            </div>
            <div class="flex flex-wrap justify-end gap-2">
              <button class="btn-danger" :disabled="acting" @click="askVoid">Void payment</button>
            </div>
          </div>
          <div v-else class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            This payment has already been {{ statusLabel(detail.payment_status).toLowerCase() }}.
            <span v-if="detail.payment_status === 'voided' && detail.void_reason" class="mt-1 block text-slate-700">
              Reason: {{ detail.void_reason }}
            </span>
            <span v-if="detail.payment_status === 'voided' && detail.payment_voided_datetime" class="mt-0.5 block text-[11px] text-slate-500">
              Voided {{ formatDateTime(detail.payment_voided_datetime) }}<span v-if="detail.payment_voided_by_name"> by {{ detail.payment_voided_by_name }}</span>.
            </span>
          </div>

          <div v-if="detailLoading" class="text-[11px] text-indigo-600">Loading full record…</div>
          <div v-if="detailError" class="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {{ detailError }}
          </div>
        </div>
      </div>
      <template #footer>
        <button class="btn-secondary" @click="closeView">Close</button>
      </template>
    </Modal>

    <Modal
      :show="confirmApprove.show"
      :title="detail?.payment_category === 'renewal' ? 'Approve renewal?' : 'Approve payment?'"
      size="md"
      @close="confirmApprove = { show: false }"
    >
      <div v-if="detail && approvePreview" class="space-y-4">
        <!-- Tenant + payment summary -->
        <div class="rounded-lg border border-slate-100 bg-slate-50 p-3 text-sm">
          <div class="font-semibold text-slate-800">
            {{ detail.tenant_display_name || tenantLabel(detail.tenant_uuid) }}
          </div>
          <div class="mt-0.5 text-xs text-slate-600">
            {{ detail.subscription_plan_name || detail.subscription_plan_code || 'Subscription plan' }}
            <span v-if="detail.subscription_plan_amount != null"> · {{ money(detail.subscription_plan_amount) }}</span>
            <span v-if="detail.subscription_days"> · {{ detail.subscription_days }} day{{ Number(detail.subscription_days) === 1 ? '' : 's' }}</span>
          </div>
        </div>

        <!-- Mode badge -->
        <div class="flex items-center gap-2">
          <span v-if="approvePreview.mode === 'renewed'"       class="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-700">Renewal</span>
          <span v-else-if="approvePreview.mode === 'immediate'" class="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-emerald-700">Immediate</span>
          <span v-else-if="approvePreview.mode === 'scheduled'" class="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-indigo-700">Scheduled</span>
          <span v-else-if="approvePreview.mode === 'blocked'"   class="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-700">Blocked</span>
          <span class="text-xs text-slate-600">{{ approvePreview.note }}</span>
        </div>

        <!-- Before / after -->
        <div class="grid grid-cols-2 gap-3">
          <div class="rounded-lg border border-slate-200 bg-white p-3">
            <div class="text-[10px] uppercase tracking-widest text-slate-500">Current</div>
            <template v-if="approvePreview.current">
              <div class="mt-0.5 text-sm font-semibold text-slate-800">
                {{ approvePreview.current.plan_name || '—' }}
              </div>
              <div class="mt-1 text-[11px] text-slate-600">
                <div v-if="approvePreview.current.start">Started: <b>{{ formatDate(approvePreview.current.start.toISOString()) }}</b></div>
                <div v-if="approvePreview.current.expiry">Expires: <b>{{ formatDate(approvePreview.current.expiry.toISOString()) }}</b></div>
              </div>
            </template>
            <div v-else class="mt-0.5 text-sm text-slate-500">No active plan</div>
          </div>

          <div class="rounded-lg border p-3"
               :class="approvePreview.mode === 'blocked' ? 'border-rose-200 bg-rose-50' : 'border-emerald-200 bg-emerald-50'">
            <div class="text-[10px] uppercase tracking-widest"
                 :class="approvePreview.mode === 'blocked' ? 'text-rose-700' : 'text-emerald-700'">
              After approval
            </div>
            <template v-if="approvePreview.next">
              <div class="mt-0.5 text-sm font-semibold text-slate-800">
                {{ approvePreview.next.plan_name || '—' }}
              </div>
              <div class="mt-1 text-[11px] text-slate-700">
                <div v-if="approvePreview.next.start">Starts: <b>{{ formatDate(approvePreview.next.start.toISOString()) }}</b></div>
                <div v-if="approvePreview.next.expiry">Expires: <b>{{ formatDate(approvePreview.next.expiry.toISOString()) }}</b></div>
                <div v-if="approvePreview.extendDays > 0" class="mt-0.5 text-emerald-700">
                  +{{ approvePreview.extendDays }} day{{ approvePreview.extendDays === 1 ? '' : 's' }}
                </div>
              </div>
            </template>
            <div v-else class="mt-0.5 text-sm text-rose-700">
              Cannot auto-approve
            </div>
          </div>
        </div>
      </div>
      <template #footer>
        <button class="btn-secondary" :disabled="acting" @click="confirmApprove = { show: false }">Cancel</button>
        <button class="btn-primary"
                :disabled="acting || approvePreview?.mode === 'blocked'"
                @click="doApprove">
          {{ acting
             ? 'Approving…'
             : (detail?.payment_category === 'renewal' ? 'Approve renewal' : 'Approve payment') }}
        </button>
      </template>
    </Modal>
    <ConfirmDialog
      :show="confirmReject.show"
      title="Reject payment?"
      :message="detail
        ? `Rejecting will notify the tenant. Reason: “${rejectReason.trim()}”.`
        : ''"
      confirm-text="Reject"
      @close="confirmReject = { show: false }"
      @confirm="doReject"
    />
    <ConfirmDialog
      :show="confirmVoid.show"
      title="Void this payment?"
      :message="detail
        ? `The payment will be marked as voided. The tenant's active subscription will NOT be rolled back. Reason: “${voidReason.trim()}”.`
        : ''"
      confirm-text="Void"
      @close="confirmVoid = { show: false }"
      @confirm="doVoid"
    />

    <!-- ─── Record Payment modal (admin logs an off-platform tenant payment) ─── -->
    <Modal :show="recordShow" title="Record Tenant Payment" size="xl" @close="closeRecord">
      <div class="space-y-4">
        <p class="rounded-md border border-indigo-100 bg-indigo-50/60 px-3 py-2 text-xs text-slate-700">
          Log a renewal payment the tenant sent you off-platform (GCash, bank transfer, cash, etc.).
          Each selected tenant renews its own current plan at its own grandfathered price —
          pick one tenant, or several to apply a single lump-sum payment across many renewals.
          All-or-nothing: if any tenant can't be renewed, nothing is saved.
        </p>

        <!-- Zone 1: shared fields -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="sm:col-span-2">
            <label class="label">
              Tenants <span class="text-rose-500">*</span>
              <span v-if="selectedTenants.length > 1" class="ml-1 text-[11px] font-normal text-slate-500">
                ({{ selectedTenants.length }} selected)
              </span>
            </label>
            <TenantMultiSelect v-model="selectedTenants"
                               :tenants="tenants"
                               :loading="tenantsLoading"
                               placeholder="Pick one or more tenants…"
                               :is-disabled-fn="tenantHasNoPlan"
                               disabled-badge="No current plan" />
            <p v-if="tenantsError" class="mt-1 text-[11px] text-rose-600">{{ tenantsError }}</p>
          </div>

          <div class="sm:col-span-2">
            <label class="label">
              {{ selectedTenants.length > 1 ? 'Total amount paid' : 'Amount paid' }}
              <span class="text-rose-500">*</span>
            </label>
            <div class="relative">
              <span class="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500">₱</span>
              <input v-model.number="recordForm.total_amount_paid"
                     @input="totalIsDirty = true"
                     type="number" min="0" step="0.01"
                     class="input pl-7 font-mono" placeholder="0.00" required />
            </div>
          </div>
        </div>

        <!-- Zone 2: per-tenant allocations (only shown for N ≥ 2) -->
        <div v-if="selectedTenants.length >= 2" class="rounded-lg border border-slate-200">
          <div class="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
            <div class="text-xs font-semibold text-slate-700">
              Per-tenant allocations
              <span v-if="splitIsCustom" class="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">custom split</span>
            </div>
            <button v-if="splitIsCustom" type="button"
                    class="text-[11px] font-semibold text-indigo-600 hover:underline"
                    @click="resetToPlanAmounts">
              Reset to plan amounts
            </button>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-sm">
              <thead>
                <tr class="text-[10px] uppercase tracking-widest text-slate-500">
                  <th class="px-3 py-1 text-left">Tenant</th>
                  <th class="px-3 py-1 text-left">Plan · Price</th>
                  <th class="px-3 py-1 text-left">Current expiry</th>
                  <th class="px-3 py-1 text-right">Amount</th>
                  <th class="px-3 py-1 text-center">Override expiry</th>
                  <th class="px-3 py-1 text-left">Preview</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="a in allocations" :key="a.tenant_uuid"
                    class="border-t border-slate-100"
                    :class="blockingTenantUuid === a.tenant_uuid ? 'bg-rose-50' : ''">
                  <td class="px-3 py-1.5 align-top">
                    <div class="font-semibold text-slate-800">{{ tenantLabel(a.tenant_uuid) }}</div>
                    <div class="font-mono text-[10px] text-slate-500">
                      {{ tenantsByUuid[a.tenant_uuid]?.store_code || '' }}
                    </div>
                  </td>
                  <td class="px-3 py-1.5 align-top text-xs">
                    <template v-if="planForTenant(a.tenant_uuid)">
                      <div class="font-semibold text-slate-800">
                        {{ planForTenant(a.tenant_uuid).name || planForTenant(a.tenant_uuid).code }}
                      </div>
                      <div class="font-mono text-[10px] text-slate-500">
                        {{ money(grandfatheredAmountForTenant(a.tenant_uuid)) }}
                      </div>
                    </template>
                    <span v-else class="text-rose-600">No plan</span>
                  </td>
                  <td class="px-3 py-1.5 align-top text-xs text-slate-700">
                    <template v-if="tenantsByUuid[a.tenant_uuid]?.current_subscription_expiry">
                      {{ formatDate(tenantsByUuid[a.tenant_uuid].current_subscription_expiry) }}
                    </template>
                    <span v-else class="text-slate-400">—</span>
                  </td>
                  <td class="px-3 py-1.5 align-top text-right">
                    <div class="relative">
                      <span class="pointer-events-none absolute inset-y-0 left-2 flex items-center text-xs text-slate-500">₱</span>
                      <input v-model.number="a.amount_paid"
                             @input="splitIsCustom = true"
                             type="number" min="0" step="0.01"
                             class="input !h-8 !py-1 pl-6 text-right font-mono !text-xs"
                             :aria-label="`Amount for ${tenantLabel(a.tenant_uuid)}`" />
                    </div>
                  </td>
                  <td class="px-3 py-1.5 align-top text-center">
                    <label class="inline-flex items-center gap-1 text-[11px] text-slate-700">
                      <input v-model="a.override_enabled" type="checkbox" class="h-3.5 w-3.5"
                             @change="onOverrideToggle(a)" />
                      Override
                    </label>
                    <input v-if="a.override_enabled"
                           v-model="a.subscription_end" type="date"
                           class="input mt-1 !h-7 !py-0.5 !text-[11px]"
                           :aria-label="`Override expiry for ${tenantLabel(a.tenant_uuid)}`" />
                  </td>
                  <td class="px-3 py-1.5 align-top text-xs">
                    <template v-if="previewForTenant(a.tenant_uuid)">
                      <template v-if="previewForTenant(a.tenant_uuid).invalid">
                        <span class="font-semibold text-rose-700">⚠ Invalid</span>
                        — override expiry must be after the current expiry.
                      </template>
                      <template v-else>
                        <!-- Current status (always shown) -->
                        <div>
                          <span class="text-slate-500">Expires</span>
                          <span class="font-semibold text-slate-800">
                            {{ formatDate(previewForTenant(a.tenant_uuid).current_expiry?.toISOString()) || '—' }}
                          </span>
                          <span v-if="previewForTenant(a.tenant_uuid).is_expired" class="text-rose-600">
                            · expired {{ -previewForTenant(a.tenant_uuid).days_remaining }}d ago
                          </span>
                          <span v-else-if="previewForTenant(a.tenant_uuid).days_remaining != null"
                                class="text-slate-500">
                            · {{ previewForTenant(a.tenant_uuid).days_remaining }}d left
                          </span>
                        </div>
                        <!-- New expiry (only when override is set + filled) -->
                        <div v-if="previewForTenant(a.tenant_uuid).mode === 'renewed'" class="mt-0.5">
                          <span class="font-semibold text-emerald-700">→ New</span>
                          <span class="font-semibold text-slate-800">
                            {{ formatDate(previewForTenant(a.tenant_uuid).new_expiry?.toISOString()) }}
                          </span>
                          <span class="text-emerald-700">· +{{ previewForTenant(a.tenant_uuid).days_added }}d</span>
                        </div>
                      </template>
                    </template>
                    <template v-else>—</template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <span class="text-slate-600">Allocated:</span>
            <span :class="allocationsMatchesTotal ? 'font-mono font-semibold text-emerald-700' : 'font-mono font-semibold text-rose-700'">
              {{ money(allocationsTotalDisplay) }} / {{ money(Number(recordForm.total_amount_paid) || 0) }}
              <span v-if="allocationsMatchesTotal" class="ml-1">✓</span>
            </span>
          </div>
        </div>

        <!-- Single-tenant renewal block (only when N=1) -->
        <div v-else-if="selectedTenants.length === 1 && allocations[0]"
             class="rounded-lg border border-slate-200 bg-slate-50/50 p-3">
          <div class="mb-2 text-xs font-semibold text-slate-700">
            Renewal details
          </div>
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-3 text-xs">
            <div>
              <div class="text-[10px] font-bold uppercase tracking-widest text-slate-500">Plan · Price</div>
              <template v-if="planForTenant(selectedTenants[0])">
                <div class="mt-0.5 text-sm font-semibold text-slate-800">
                  {{ planForTenant(selectedTenants[0]).name || planForTenant(selectedTenants[0]).code }}
                </div>
                <div class="font-mono text-[10px] text-slate-500">
                  {{ money(grandfatheredAmountForTenant(selectedTenants[0])) }}
                </div>
              </template>
              <span v-else class="text-rose-600">No plan</span>
            </div>
            <div>
              <div class="text-[10px] font-bold uppercase tracking-widest text-slate-500">Current expiry</div>
              <div class="mt-0.5 text-sm font-semibold text-slate-800">
                {{ formatDate(tenantsByUuid[selectedTenants[0]]?.current_subscription_expiry) || '—' }}
              </div>
            </div>
            <div>
              <label class="inline-flex items-center gap-2 text-[11px] font-semibold text-slate-700">
                <input v-model="allocations[0].override_enabled" type="checkbox" class="h-3.5 w-3.5"
                       @change="onOverrideToggle(allocations[0])" />
                Override new expiry
              </label>
              <input v-if="allocations[0].override_enabled"
                     v-model="allocations[0].subscription_end" type="date"
                     class="input mt-1 !h-8 !py-1 !text-xs" />
            </div>
          </div>
          <div class="mt-2 text-xs text-slate-600">
            <template v-if="previewForTenant(selectedTenants[0])">
              <template v-if="previewForTenant(selectedTenants[0]).invalid">
                <span class="font-semibold text-rose-700">⚠ Invalid</span>
                — override expiry must be after the current expiry.
              </template>
              <template v-else>
                <div>
                  <span class="text-slate-500">Expires</span>
                  <span class="font-semibold text-slate-800">
                    {{ formatDate(previewForTenant(selectedTenants[0]).current_expiry?.toISOString()) || '—' }}
                  </span>
                  <span v-if="previewForTenant(selectedTenants[0]).is_expired" class="text-rose-600">
                    · expired {{ -previewForTenant(selectedTenants[0]).days_remaining }}d ago
                  </span>
                  <span v-else-if="previewForTenant(selectedTenants[0]).days_remaining != null"
                        class="text-slate-500">
                    · {{ previewForTenant(selectedTenants[0]).days_remaining }}d left
                  </span>
                </div>
                <div v-if="previewForTenant(selectedTenants[0]).mode === 'renewed'" class="mt-0.5">
                  <span class="font-semibold text-emerald-700">→ New</span>
                  <span class="font-semibold text-slate-800">
                    {{ formatDate(previewForTenant(selectedTenants[0]).new_expiry?.toISOString()) }}
                  </span>
                  <span class="text-emerald-700">· +{{ previewForTenant(selectedTenants[0]).days_added }}d</span>
                </div>
              </template>
            </template>
          </div>
        </div>

        <!-- Receipt (optional) -->
        <div>
          <label class="label">Receipt image (optional)</label>
          <div class="flex items-start gap-3">
            <div class="relative flex h-28 w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed border-slate-300 bg-slate-50">
              <img v-if="recordFileUrl" :src="recordFileUrl" class="h-full w-full object-contain" />
              <div v-else class="px-1 text-center text-[10px] text-slate-500">Attach a screenshot</div>
              <div v-if="recordExtractionBusy"
                   class="absolute inset-0 flex items-center justify-center bg-white/70 backdrop-blur-sm">
                <svg viewBox="0 0 24 24" class="h-6 w-6 animate-spin text-indigo-600" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 12a9 9 0 11-6.219-8.56"/>
                </svg>
              </div>
            </div>
            <div class="flex flex-col gap-2">
              <label class="btn-secondary cursor-pointer !text-xs">
                {{ recordFile ? 'Replace image' : 'Choose image' }}
                <input id="record-receipt-input" type="file" accept="image/*" class="hidden"
                       @change="onRecordReceiptPick" />
              </label>
              <button v-if="recordFile" type="button" class="btn-ghost !text-xs"
                      @click="discardRecordReceiptPick">Discard</button>
              <p class="text-[11px] text-slate-500">
                Optional — attach the screenshot the tenant forwarded, if you have one.
                We'll try to auto-fill the fields below from the image.
              </p>
            </div>
          </div>
          <div v-if="recordExtractionMessage"
               class="mt-2 rounded-md border px-3 py-2 text-xs"
               :class="recordExtractionTone === 'emerald' ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : recordExtractionTone === 'rose' ? 'border-rose-200 bg-rose-50 text-rose-800'
                        : 'border-slate-200 bg-slate-50 text-slate-700'">
            <div class="flex items-start gap-2">
              <svg v-if="recordExtractionBusy" viewBox="0 0 24 24" class="mt-0.5 h-3.5 w-3.5 animate-spin shrink-0" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M21 12a9 9 0 11-6.219-8.56"/>
              </svg>
              <svg v-else-if="recordExtractionTone === 'emerald'" viewBox="0 0 24 24" class="mt-0.5 h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2.5"
                   stroke-linecap="round" stroke-linejoin="round">
                <polyline points="20 6 9 17 4 12"/>
              </svg>
              <span>{{ recordExtractionMessage }}</span>
            </div>
          </div>
        </div>

        <!-- Payment details -->
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label class="label">Payment method</label>
            <select v-model="recordForm.payment_method" class="input">
              <option v-for="m in PAYMENT_METHODS" :key="m.value" :value="m.value">{{ m.label }}</option>
            </select>
          </div>
          <div>
            <label class="label">Method name</label>
            <input v-model="recordForm.payment_method_name" class="input" placeholder="e.g. GCash, BDO Online" />
          </div>
          <div>
            <label class="label">Reference number</label>
            <input v-model="recordForm.payment_reference_number" class="input font-mono"
                   placeholder="From the receipt" />
          </div>
          <div>
            <label class="label">Payee account number</label>
            <input v-model="recordForm.payee_account_number" class="input font-mono"
                   placeholder="Account you received payment to" />
          </div>
          <div class="sm:col-span-2">
            <label class="label">Payment date &amp; time</label>
            <input v-model="recordForm.payment_datetime" type="datetime-local" class="input" />
          </div>
        </div>

        <div v-if="recordError"
             class="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {{ recordError }}
        </div>
      </div>
      <template #footer>
        <button class="btn-secondary" :disabled="recordSaving" @click="closeRecord">Cancel</button>
        <button class="btn-primary"
                :disabled="recordSaving || recordExtractionBusy || !allocationsMatchesTotal || selectedTenants.length === 0"
                @click="submitRecord">
          {{ recordSaving
             ? 'Submitting…'
             : (selectedTenants.length >= 2
                ? `Record payment for ${selectedTenants.length} tenants`
                : 'Record payment') }}
        </button>
      </template>
    </Modal>
  </div>
</template>
