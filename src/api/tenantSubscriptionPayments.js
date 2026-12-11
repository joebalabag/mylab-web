import { api } from './client'

// Tenant subscription payment CRUD.
// Admin token → cross-tenant. User token → auto-scoped to own tenant.
export function listPayments(filters = {}) {
  const query = {}
  if (filters.tenant_uuid)    query.tenant_uuid    = filters.tenant_uuid
  if (filters.payment_status) query.payment_status = filters.payment_status
  if (filters.keywords)       query.keywords       = filters.keywords
  if (filters.date_from)      query.date_from      = filters.date_from
  if (filters.date_to)        query.date_to        = filters.date_to
  if (Array.isArray(filters.status) && filters.status.length) query.status = filters.status
  query.page_number = filters.page_number ?? 0
  query.page_size   = filters.page_size   ?? 0
  return api.get('/tenant-subscription-payment/dashboard', { query })
}

export function viewPayment(uuid) {
  return api.get(`/tenant-subscription-payment/view/${uuid}`)
}

// Tenant (or admin on tenant's behalf) submits a proof-of-payment. The receipt
// image itself must be uploaded first via POST /ai-extraction/receipt, and its
// returned `file_url` passed here as `payment_attachment_url`.
//
// payload: {
//   tenant_uuid?,                 // admin token only
//   subscription_plan_uuid,       // required
//   amount_paid,                  // required
//   payment_attachment_url?,      // /public/... URL from /ai-extraction/receipt
//   payment_reference_number?,
//   payee_account_number?,
//   payment_method?,
//   payment_method_name?,
//   payment_datetime?,            // ISO 8601 with timezone offset
//   ai_extraction?                // whole extraction object from /ai-extraction/receipt
// }
export function uploadPayment(payload) {
  const body = {}
  for (const [k, v] of Object.entries(payload || {})) {
    if (v === undefined || v === null || v === '') continue
    body[k] = v
  }
  return api.post('/tenant-subscription-payment/upload', body)
}

// Same payload shape as uploadPayment, but hits the renewal endpoint — the
// server stamps payment_category='renewal' and freezes commercial fields
// (amount, days, warn-days) from the tenant snapshot so a mid-cycle plan-price
// bump never changes an existing tenant's renewal cost.
export function uploadRenewal(payload) {
  const body = {}
  for (const [k, v] of Object.entries(payload || {})) {
    if (v === undefined || v === null || v === '') continue
    body[k] = v
  }
  return api.post('/tenant-subscription-payment/renewal', body)
}

// Super admin only. Atomically renews subscriptions for 1..50 tenants in one
// off-platform payment. Each tenant renews its OWN current plan at its OWN
// grandfathered price (tenants.current_subscription_plan_amount). No shared
// plan uuid — the server derives each row's plan from the tenant snapshot.
//
// payload: {
//   tenant_uuids: string[],                            // 1..50, unique; each must have current_subscription_plan_uuid
//   allocations: Array<{
//     tenant_uuid: string,
//     amount_paid: number,                             // defaults to tenant.current_subscription_plan_amount
//     subscription_end?: string                        // 'YYYY-MM-DD' — end-date-only override
//   }>,
//   total_amount_paid: number,
//   payment_attachment_url?: string,
//   payment_reference_number?: string,
//   payee_account_number?: string,
//   payment_method?: string,
//   payment_method_name?: string,
//   payment_datetime?: string,                         // ISO 8601
//   ai_extraction?: any
// }
//
// Returns: { payment_group_uuid, results: [...], warnings: [...] }.
// Every row in results has activation_mode === 'renewed' (group flow is
// renewal-only in v2).
//
// On validation failure, the thrown error carries blocking_tenant_uuid and
// reason inside err.payload (see client.js — it attaches the full body to
// err.payload on non-2xx responses).
export function recordGroupPayment(payload) {
  const body = {}
  for (const [k, v] of Object.entries(payload || {})) {
    if (v === undefined || v === null || v === '') continue
    body[k] = v
  }
  return api.post('/tenant-subscription-payment/record-group', body)
}

// Admin only.
// opts: { subscription_start?, subscription_end? } — ISO date strings, both
// optional. Providing either triggers the admin-override path on the backend
// (bypasses the >5-days-remaining block; explicit end wins over plan days).
export function approvePayment(uuid, opts) {
  const body = {}
  if (opts && typeof opts === 'object') {
    if (opts.subscription_start) body.subscription_start = opts.subscription_start
    if (opts.subscription_end)   body.subscription_end   = opts.subscription_end
  } else if (typeof opts === 'string' && opts) {
    // Back-compat with callers that pass a bare subscription_start string.
    body.subscription_start = opts
  }
  return api.patch(`/tenant-subscription-payment/approve/${uuid}`, body)
}

// Admin only.
export function rejectPayment(uuid, rejection_reason) {
  return api.patch(`/tenant-subscription-payment/reject/${uuid}`, { rejection_reason })
}

// Admin only. Book-keeping void — flips an approved payment's status to
// `voided` and records who/when/why. Does NOT roll back the tenant's active
// subscription; use the Record Payment modal's "Adjust current expiry"
// override if a subscription rollback is also needed.
export function voidPayment(uuid, void_reason) {
  return api.patch(`/tenant-subscription-payment/void/${uuid}`, { void_reason })
}

// Ask the backend to prepare a PayPal Order for a plan. Returns
// { order_id, amount, currency }. Feed order_id into the Smart Button.
export function paypalCreateOrder({ tenant_uuid, subscription_plan_uuid }) {
  const body = { subscription_plan_uuid }
  if (tenant_uuid) body.tenant_uuid = tenant_uuid
  return api.post('/tenant-subscription-payment/paypal/create-order', body)
}

// Renewal variant — server uses the tenant's grandfathered plan amount for the
// PayPal charge, not the plan catalog's current price.
export function paypalCreateRenewalOrder({ tenant_uuid, subscription_plan_uuid }) {
  const body = { subscription_plan_uuid }
  if (tenant_uuid) body.tenant_uuid = tenant_uuid
  return api.post('/tenant-subscription-payment/paypal/renewal/create-order', body)
}

// Capture the order after the shopper approves in the PayPal popup. Idempotent
// — safe to call again if the network drops. Returns the payment row and the
// activation_mode ('immediate' | 'scheduled' | 'noop').
export function paypalCaptureOrder({ tenant_uuid, order_id }) {
  const body = { order_id }
  if (tenant_uuid) body.tenant_uuid = tenant_uuid
  return api.post('/tenant-subscription-payment/paypal/capture-order', body)
}
