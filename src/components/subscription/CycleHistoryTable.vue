<script setup>
import { money, formatDate, formatDateTime } from '../../utils/format'

defineProps({
  cycles:  { type: Array, default: () => [] },
  loading: { type: Boolean, default: false }
})
</script>

<template>
  <div class="overflow-x-auto">
    <table class="table">
      <thead>
        <tr>
          <th>Plan</th>
          <th>Period</th>
          <th class="text-right">Duration</th>
          <th class="text-right">Amount</th>
          <th>Activated</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="loading && !cycles.length">
          <td colspan="6" class="py-4 text-center text-sm text-slate-500 dark:text-slate-400">Loading…</td>
        </tr>
        <tr v-else-if="!cycles.length">
          <td colspan="6" class="py-4 text-center text-sm text-slate-500 dark:text-slate-400">
            No subscription cycles on record yet.
          </td>
        </tr>
        <tr v-for="c in cycles" :key="c.uuid"
            :class="c._state === 'current' ? 'bg-emerald-50/40 dark:bg-emerald-900/10' : ''">
          <td>
            <div class="font-semibold text-slate-800 dark:text-slate-100">
              {{ c.subscription_plan_name || c.subscription_plan_code || '—' }}
            </div>
            <div class="text-[10px] text-slate-500 dark:text-slate-400 font-mono">{{ c.subscription_plan_code }}</div>
          </td>
          <td class="text-xs text-slate-700 dark:text-slate-200">
            {{ formatDate(c.subscription_start || c.start_date) }}
            <span class="text-slate-400 dark:text-slate-500"> → </span>
            {{ c._end ? formatDate(c._end.toISOString()) : '—' }}
          </td>
          <td class="text-right text-xs text-slate-700 dark:text-slate-200">
            {{ c.subscription_days ? `${c.subscription_days} days` : '—' }}
          </td>
          <td class="text-right font-semibold text-slate-800 dark:text-slate-100">
            {{ c.amount_paid != null ? money(c.amount_paid) : money(c.subscription_plan_amount) }}
          </td>
          <td class="text-xs text-slate-600 dark:text-slate-300">
            {{ formatDateTime(c.activated_at || c.reviewed_at || c.updated_at || c.created_at) }}
          </td>
          <td>
            <span v-if="c._state === 'current'" class="badge-success">Current</span>
            <span v-else-if="c._state === 'upcoming'" class="badge-info">Upcoming</span>
            <span v-else class="badge-muted">Ended</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
