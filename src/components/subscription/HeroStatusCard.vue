<script setup>
import { computed } from 'vue'
import { money, formatDate } from '../../utils/format'

const props = defineProps({
  subscription:         { type: Object, default: () => ({}) },
  subscriptionState:    { type: String, required: true },   // 'none' | 'active' | 'expiring-soon' | 'expired'
  daysRemaining:        { type: Number, default: null },
  scheduledCycleExists: { type: Boolean, default: false },
  pendingPaymentExists: { type: Boolean, default: false },
  availablePlanCount:   { type: Number, default: 0 }
})
const emit = defineEmits(['renew', 'change'])

const planName = computed(() => {
  const s = props.subscription || {}
  return s.current_subscription_plan_name
      || s.current_subscription_plan_code
      || (s.current_subscription_plan_uuid ? 'Subscription plan' : 'No plan on file')
})
const planCode   = computed(() => props.subscription?.current_subscription_plan_code || '')
const planPrice  = computed(() => Number(props.subscription?.current_subscription_plan_amount) || 0)
const planDays   = computed(() => Number(props.subscription?.current_subscription_days) || 0)
const startIso   = computed(() => props.subscription?.current_subscription_start || null)
const expiryIso  = computed(() => props.subscription?.current_subscription_expiry || null)
const warnDays   = computed(() => Number(props.subscription?.current_subscription_expiry_warning_days) || 0)

// Progress: elapsed / total, clamped. Returns null when the data is insufficient.
const progress = computed(() => {
  const total = planDays.value
  if (!total || total <= 0 || props.daysRemaining == null) return null
  const elapsed = total - props.daysRemaining
  return Math.max(0, Math.min(1, elapsed / total))
})

const progressColor = computed(() => {
  switch (props.subscriptionState) {
    case 'expiring-soon': return 'bg-amber-500'
    case 'expired':       return 'bg-rose-500'
    default:              return 'bg-emerald-500'
  }
})

const chip = computed(() => {
  switch (props.subscriptionState) {
    case 'active':         return { label: 'Active',         cls: 'badge-success' }
    case 'expiring-soon':  return { label: 'Expiring soon',  cls: 'badge-warn'    }
    case 'expired':        return { label: 'Expired',        cls: 'badge-danger'  }
    default:               return { label: 'No plan',        cls: 'badge-muted'   }
  }
})

const renewLabel = computed(() => {
  if (props.scheduledCycleExists) return 'Payment Queued'
  if (props.pendingPaymentExists) return 'Payment Pending Review'
  switch (props.subscriptionState) {
    case 'none':           return 'Contact Platform'
    case 'active':         return 'Renew Early'
    case 'expiring-soon':  return 'Renew current plan'
    case 'expired':        return 'Reactivate current plan'
    default:               return 'Renew'
  }
})

const canRenew = computed(() => {
  if (props.scheduledCycleExists) return false
  if (props.pendingPaymentExists) return false
  return props.subscriptionState === 'expiring-soon' || props.subscriptionState === 'expired'
})

const renewClass = computed(() => {
  if (!canRenew.value) return 'btn-secondary'
  if (props.subscriptionState === 'expired') return 'btn-danger'
  return 'btn-primary'
})

// Change button is secondary, and only visible when the tenant has a plan,
// isn't already-queued, isn't blocked by a pending payment, and at least 2
// plans exist to pick from.
const showChange = computed(() =>
  !props.scheduledCycleExists
  && !props.pendingPaymentExists
  && props.subscriptionState !== 'none'
  && (props.subscriptionState === 'expiring-soon' || props.subscriptionState === 'expired')
  && props.availablePlanCount >= 2
)

// Expected "opens on" date = expiry minus warn days.
const opensOnDate = computed(() => {
  if (!expiryIso.value || !warnDays.value) return ''
  const d = new Date(String(expiryIso.value).replace(' ', 'T'))
  if (isNaN(d.getTime())) return ''
  d.setDate(d.getDate() - warnDays.value)
  return formatDate(d.toISOString())
})

const hint = computed(() => {
  if (props.scheduledCycleExists) {
    return `✓ Next cycle paid — activates when the current plan expires.`
  }
  if (props.pendingPaymentExists) {
    return '⏳ A payment is awaiting platform review. Contact support to void it if you need to resubmit.'
  }
  if (props.subscriptionState === 'none') {
    return 'ⓘ Awaiting plan assignment.'
  }
  if (props.subscriptionState === 'active') {
    if (warnDays.value && opensOnDate.value) {
      return `ⓘ Renewal opens ${warnDays.value} day${warnDays.value === 1 ? '' : 's'} before expiry (${opensOnDate.value}).`
    }
    return 'ⓘ Renewal opens when the plan nears expiry.'
  }
  if (props.subscriptionState === 'expiring-soon') {
    if (props.daysRemaining == null) return '⚠ Expires soon.'
    return `⚠ Expires in ${props.daysRemaining} day${props.daysRemaining === 1 ? '' : 's'}.`
  }
  if (props.subscriptionState === 'expired') {
    return '● Service suspended — pay now to reactivate.'
  }
  return ''
})
</script>

<template>
  <div class="card-body">
    <div class="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-2">
            <h2 class="text-lg font-bold text-slate-800 dark:text-slate-100">{{ planName }}</h2>
            <span :class="chip.cls">{{ chip.label }}</span>
          </div>
          <div v-if="planCode" class="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">{{ planCode }}</div>
          <div v-if="planPrice || planDays" class="mt-1 text-sm text-slate-600 dark:text-slate-300">
            <span v-if="planPrice" class="font-semibold text-slate-800 dark:text-slate-100">{{ money(planPrice) }}</span>
            <span v-if="planPrice && planDays"> · </span>
            <span v-if="planDays">{{ planDays }} day{{ planDays === 1 ? '' : 's' }}</span>
          </div>
        </div>
      </div>

      <div v-if="startIso || expiryIso" class="mt-4 grid grid-cols-2 gap-3 text-sm">
        <div>
          <div class="text-[10px] uppercase tracking-widest text-slate-500 dark:text-slate-400">Started</div>
          <div class="text-slate-800 dark:text-slate-100">{{ formatDate(startIso) || '—' }}</div>
        </div>
        <div>
          <div class="text-[10px] uppercase tracking-widest text-slate-500 dark:text-slate-400">Expires</div>
          <div class="text-slate-800 dark:text-slate-100">{{ formatDate(expiryIso) || '—' }}</div>
        </div>
      </div>

      <div v-if="progress != null" class="mt-3" role="progressbar"
           :aria-valuenow="Math.round(progress * 100)" aria-valuemin="0" aria-valuemax="100">
        <div class="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div class="h-full transition-all duration-500"
               :class="progressColor"
               :style="{ width: `${Math.round(progress * 100)}%` }" />
        </div>
        <div v-if="daysRemaining != null" class="mt-1 text-[11px]"
             :class="subscriptionState === 'expired' ? 'text-rose-700'
                      : subscriptionState === 'expiring-soon' ? 'text-amber-700'
                      : 'text-slate-500 dark:text-slate-400'">
          <template v-if="daysRemaining < 0">
            Expired {{ -daysRemaining }} day{{ daysRemaining === -1 ? '' : 's' }} ago
          </template>
          <template v-else>
            {{ daysRemaining }} day{{ daysRemaining === 1 ? '' : 's' }} remaining
          </template>
        </div>
      </div>

      <div class="mt-5 flex flex-col items-center gap-2">
        <button type="button"
                v-if="subscriptionState !== 'none'"
                :class="renewClass"
                :disabled="!canRenew"
                :aria-disabled="!canRenew"
                @click="emit('renew')">
          {{ renewLabel }}
        </button>

        <button type="button"
                v-if="showChange"
                class="btn-ghost !text-xs"
                @click="emit('change')">
          Change subscription plan ▸
        </button>

        <div v-if="hint"
             role="status"
             class="text-[11px] text-slate-500 dark:text-slate-400">
          {{ hint }}
        </div>
      </div>
    </div>
  </div>
</template>
