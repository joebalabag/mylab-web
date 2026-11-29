<script setup>
import { money, formatDateTime } from '../../utils/format'

defineProps({
  payments: { type: Array, default: () => [] },
  loading:  { type: Boolean, default: false }
})
defineEmits(['view-receipt'])
</script>

<template>
  <div class="overflow-x-auto">
    <table class="table">
      <thead>
        <tr>
          <th>Submitted</th>
          <th>Plan</th>
          <th class="text-right">Plan Price</th>
          <th class="text-right">Amount Paid</th>
          <th>Method</th>
          <th>Reference</th>
          <th>Status</th>
          <th class="text-right">Receipt</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="loading && !payments.length">
          <td colspan="8" class="py-4 text-center text-sm text-slate-500 dark:text-slate-400">Loading…</td>
        </tr>
        <tr v-else-if="!payments.length">
          <td colspan="8" class="py-4 text-center text-sm text-slate-500 dark:text-slate-400">No payments submitted yet.</td>
        </tr>
        <tr v-for="p in payments" :key="p.uuid">
          <td class="text-xs text-slate-600 dark:text-slate-300">{{ formatDateTime(p.created_at) }}</td>
          <td>
            <div class="flex items-start gap-1.5">
              <span class="mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider"
                    :class="p.payment_category === 'renewal'
                            ? 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            : 'bg-brand-100 text-brand-700 dark:bg-brand-900/60 dark:text-brand-200'">
                {{ p.payment_category === 'renewal' ? 'Renewal' : 'Change' }}
              </span>
              <div>
                <div class="font-semibold text-slate-800 dark:text-slate-100">{{ p.subscription_plan_name || p.subscription_plan_code || '—' }}</div>
                <div class="text-[10px] text-slate-500 dark:text-slate-400 font-mono">{{ p.subscription_plan_code }}</div>
              </div>
            </div>
          </td>
          <td class="text-right text-slate-700 dark:text-slate-200">{{ money(p.subscription_plan_amount) }}</td>
          <td class="text-right font-semibold text-slate-800 dark:text-slate-100">
            {{ p.amount_paid != null ? money(p.amount_paid) : '—' }}
            <div v-if="p.amount_paid != null && Number(p.amount_paid) !== Number(p.subscription_plan_amount)"
                 class="text-[10px] font-normal"
                 :class="Number(p.amount_paid) < Number(p.subscription_plan_amount) ? 'text-rose-600' : 'text-emerald-600'">
              {{ Number(p.amount_paid) < Number(p.subscription_plan_amount) ? 'Short' : 'Over' }}
              by {{ money(Math.abs(Number(p.amount_paid) - Number(p.subscription_plan_amount))) }}
            </div>
          </td>
          <td class="text-xs">
            {{ p.payment_method_name || p.payment_method || '—' }}
          </td>
          <td class="font-mono text-[11px]">{{ p.payment_reference_number || '—' }}</td>
          <td>
            <span v-if="p.payment_status === 'approved'" class="badge-success">Approved</span>
            <span v-else-if="p.payment_status === 'rejected'" class="badge-danger" :title="p.rejection_reason || ''">Rejected</span>
            <span v-else class="badge-warn">Pending</span>
          </td>
          <td class="text-right">
            <button v-if="p.payment_attachment_file" type="button"
                    class="text-xs font-semibold text-brand-600 hover:underline"
                    @click="$emit('view-receipt', p)">View</button>
            <span v-else class="text-xs text-slate-400 dark:text-slate-500">—</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
