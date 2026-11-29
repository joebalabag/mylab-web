<script setup>
import { money, formatDate } from '../../utils/format'

defineProps({
  cycle: { type: Object, required: true }
})
</script>

<template>
  <div class="border-t border-brand-100 bg-brand-50/60 dark:border-brand-900/50 dark:bg-brand-900/20 px-4 py-3">
    <div class="flex items-start gap-3">
      <svg viewBox="0 0 24 24" class="mt-0.5 h-5 w-5 shrink-0 text-brand-600" fill="none"
           stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="4" width="18" height="18" rx="2"/>
        <line x1="16" y1="2" x2="16" y2="6"/>
        <line x1="8" y1="2" x2="8" y2="6"/>
        <line x1="3" y1="10" x2="21" y2="10"/>
        <polyline points="9 16 11 18 15 14"/>
      </svg>
      <div class="min-w-0 flex-1">
        <div class="text-xs font-bold uppercase tracking-widest text-brand-700 dark:text-brand-300">Next subscription queued</div>
        <div class="mt-0.5 text-sm text-slate-800 dark:text-slate-100">
          <b>{{ cycle.subscription_plan_name || cycle.subscription_plan_code || 'Subscription plan' }}</b>
          <span v-if="cycle.subscription_plan_amount">
            · {{ money(cycle.subscription_plan_amount) }}
          </span>
          <span v-if="cycle.subscription_days">
            · {{ cycle.subscription_days }} day{{ cycle.subscription_days === 1 ? '' : 's' }}
          </span>
        </div>
        <div class="text-xs text-slate-600 dark:text-slate-300">
          Activates on <b>{{ formatDate(cycle.subscription_start) || '—' }}</b>
          (when your current plan expires) and runs until
          <b>{{ formatDate(cycle.subscription_end) || '—' }}</b>.
        </div>
        <div class="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
          You've already paid — no need to submit another payment until this cycle nears its own expiry.
        </div>
      </div>
    </div>
  </div>
</template>
