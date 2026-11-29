<script setup>
import { ref, computed } from 'vue'
import { useTenantStore } from '../../stores/tenant'
import ReportHeader from '../../components/ReportHeader.vue'
import BarChart from '../../components/BarChart.vue'
import { getCensusReport } from '../../api/reports'
import { exportCsv, printReport } from '../../utils/csvExport'

const tenant = useTenantStore()
const filters = ref({})
const data = ref(null)
const loading = ref(false)
const error = ref('')

// Tab + metric toggles.
const tab = ref('compliance')          // 'compliance' | 'workload'
const metric = ref('both')             // 'patients' | 'reports' | 'both'

async function reload(f) {
  filters.value = f; loading.value = true; error.value = ''
  try { data.value = await getCensusReport(f) }
  catch (e) { error.value = e?.message || 'Failed to load' }
  finally { loading.value = false }
}

// ─── Compliance: lift the flat rows into a dense 2-D structure for rendering.
const AGE_BRACKETS = ['0-4', '5-14', '15-19', '20-29', '30-39', '40-49', '50-59', '60+', 'unknown']
const SEXES = ['M', 'F', 'unknown']
const CASES = ['OPD', 'IPD', 'ER', 'unknown']

const complianceGrid = computed(() => {
  const g = {}
  for (const b of AGE_BRACKETS) {
    g[b] = {}
    for (const s of SEXES) {
      g[b][s] = {}
      for (const c of CASES) g[b][s][c] = { patients: 0, reports: 0 }
    }
  }
  for (const r of (data.value?.compliance?.rows ?? [])) {
    g[r.age_bracket]?.[r.sex]?.[r.case_type] &&
      (g[r.age_bracket][r.sex][r.case_type] = { patients: r.patients, reports: r.reports })
  }
  return g
})
const complianceTotals = computed(() => data.value?.compliance?.totals ?? { patients: 0, reports: 0 })

// Cell rendering helper — respects the metric chip.
function cell(v) {
  if (metric.value === 'patients') return v.patients
  if (metric.value === 'reports')  return v.reports
  return `${v.patients} / ${v.reports}`
}

// Workload chart — daily total across all sections.
const workChartLabels = computed(() => data.value?.workload?.dates ?? [])
const workChartData = computed(() => {
  const dates = data.value?.workload?.dates ?? []
  const t = data.value?.workload?.totals_per_date ?? {}
  return dates.map(d => Number((t[d]?.[metric.value === 'patients' ? 'patients' : 'reports']) ?? 0))
})

// Workload grid lookup helper.
function workCell(section_code, date) {
  const row = (data.value?.workload?.rows ?? []).find(r => r.section_code === section_code && r.date === date)
  return cell(row ?? { patients: 0, reports: 0 })
}

function exportRows() {
  // Flatten compliance.rows to CSV. Workload tab has its own export when tab='workload'.
  if (tab.value === 'workload') {
    const workRows = []
    for (const sec of (data.value?.workload?.sections ?? [])) {
      for (const d of (data.value?.workload?.dates ?? [])) {
        const row = (data.value?.workload?.rows ?? []).find(r => r.section_code === sec.code && r.date === d)
        workRows.push({
          section_code: sec.code,
          section_name: sec.name,
          date: d,
          patients: row?.patients ?? 0,
          reports:  row?.reports  ?? 0,
        })
      }
    }
    exportCsv(`census-workload-${filters.value.date_from || 'all'}_${filters.value.date_to || 'now'}`,
      workRows, [
        { key: 'section_code', label: 'Section Code' },
        { key: 'section_name', label: 'Section Name' },
        { key: 'date',         label: 'Date' },
        { key: 'patients',     label: 'Patients' },
        { key: 'reports',      label: 'Reports' },
      ])
    return
  }
  const rows = data.value?.compliance?.rows ?? []
  exportCsv(`census-compliance-${filters.value.date_from || 'all'}_${filters.value.date_to || 'now'}`,
    rows, [
      { key: 'age_bracket', label: 'Age Bracket' },
      { key: 'sex',         label: 'Sex' },
      { key: 'case_type',   label: 'Case Type' },
      { key: 'patients',    label: 'Patients' },
      { key: 'reports',     label: 'Reports' },
    ])
}
</script>

<template>
  <div class="flex h-full flex-col gap-4 overflow-auto pb-8">
    <ReportHeader title="Census Report"
                  description="Patient-centric throughput over finalized lab reports. Compliance crosstab (age × sex × case type) and workload grid (section × date)."
                  :loading="loading"
                  @change="reload" @export-csv="exportRows" @print="printReport" />

    <div v-if="error" class="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{{ error }}</div>

    <div class="print-area space-y-4">
      <div class="hidden print:block text-center">
        <h1 class="text-lg font-bold">{{ tenant.current?.name || 'Laboratory' }} — Census</h1>
        <div class="text-xs">{{ filters.date_from }} to {{ filters.date_to }}</div>
      </div>

      <!-- Tab + metric toolbar -->
      <div class="flex flex-wrap items-center gap-2 print:hidden">
        <div class="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden">
          <button class="px-3 py-1 text-xs"
                  :class="tab==='compliance' ? 'bg-slate-800 text-white' : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'"
                  @click="tab='compliance'">Compliance</button>
          <button class="px-3 py-1 text-xs"
                  :class="tab==='workload' ? 'bg-slate-800 text-white' : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'"
                  @click="tab='workload'">Workload</button>
        </div>
        <div class="inline-flex rounded-md border border-slate-200 dark:border-slate-700 overflow-hidden ml-auto">
          <button class="px-3 py-1 text-xs"
                  :class="metric==='patients' ? 'bg-slate-800 text-white' : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'"
                  @click="metric='patients'">Patients</button>
          <button class="px-3 py-1 text-xs"
                  :class="metric==='reports' ? 'bg-slate-800 text-white' : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'"
                  @click="metric='reports'">Reports</button>
          <button class="px-3 py-1 text-xs"
                  :class="metric==='both' ? 'bg-slate-800 text-white' : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200'"
                  @click="metric='both'">Both</button>
        </div>
      </div>

      <!-- Compliance tab -->
      <div v-if="tab==='compliance'" class="card overflow-hidden">
        <div class="overflow-x-auto">
          <table class="table w-full text-xs">
            <thead class="bg-slate-50 dark:bg-slate-800">
              <tr>
                <th rowspan="2" class="align-bottom">Age</th>
                <th v-for="s in SEXES" :key="s" :colspan="CASES.length" class="text-center capitalize">{{ s === 'unknown' ? 'Unknown' : s }}</th>
              </tr>
              <tr>
                <template v-for="s in SEXES" :key="s">
                  <th v-for="c in CASES" :key="s+c" class="text-right">{{ c === 'unknown' ? '?' : c }}</th>
                </template>
              </tr>
            </thead>
            <tbody>
              <tr v-if="!data" class="border-b border-slate-100 dark:border-slate-800">
                <td :colspan="1 + SEXES.length * CASES.length" class="py-4 text-center text-xs text-slate-400 dark:text-slate-500">
                  {{ loading ? 'Loading…' : 'No data in this range.' }}
                </td>
              </tr>
              <template v-else>
                <tr v-for="b in AGE_BRACKETS" :key="b" class="border-b border-slate-100 dark:border-slate-800">
                  <td class="font-semibold">{{ b === 'unknown' ? 'Unknown' : b }}</td>
                  <template v-for="s in SEXES" :key="s">
                    <td v-for="c in CASES" :key="s+c" class="text-right">{{ cell(complianceGrid[b][s][c]) }}</td>
                  </template>
                </tr>
              </template>
            </tbody>
            <tfoot v-if="data" class="bg-slate-100 dark:bg-slate-800">
              <tr class="font-bold">
                <td>Total</td>
                <td :colspan="SEXES.length * CASES.length" class="text-right">{{ cell(complianceTotals) }}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <!-- Workload tab -->
      <div v-if="tab==='workload'" class="space-y-4">
        <div class="card">
          <div class="card-header">
            <div class="text-sm font-semibold text-slate-800 dark:text-slate-100">Daily total ({{ metric==='patients' ? 'Patients' : 'Reports' }})</div>
          </div>
          <div class="card-body">
            <div v-if="loading" class="h-56 animate-pulse rounded bg-slate-50 dark:bg-slate-800"></div>
            <div v-else-if="!(data?.workload?.dates?.length)" class="flex h-56 items-center justify-center text-xs text-slate-400 dark:text-slate-500">
              No finalized reports in this range.
            </div>
            <div v-else class="h-56"><BarChart :labels="workChartLabels" :data="workChartData" :label="metric==='patients' ? 'Patients' : 'Reports'" /></div>
          </div>
        </div>

        <div class="card overflow-hidden">
          <div class="overflow-x-auto">
            <table class="table w-full text-xs">
              <thead class="bg-slate-50 dark:bg-slate-800 sticky top-0">
                <tr>
                  <th class="sticky left-0 bg-slate-50 dark:bg-slate-800 text-left">Section</th>
                  <th v-for="d in (data?.workload?.dates ?? [])" :key="d" class="text-right whitespace-nowrap">{{ d.slice(5) }}</th>
                  <th class="text-right font-bold">Total</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="!data?.workload?.sections?.length">
                  <td :colspan="(data?.workload?.dates?.length ?? 0) + 2" class="py-4 text-center text-xs text-slate-400 dark:text-slate-500">
                    {{ loading ? 'Loading…' : 'No finalized reports in this range.' }}
                  </td>
                </tr>
                <tr v-for="sec in (data?.workload?.sections ?? [])" :key="sec.code" class="border-b border-slate-100 dark:border-slate-800">
                  <td class="sticky left-0 bg-white dark:bg-slate-900 font-semibold">{{ sec.name }}</td>
                  <td v-for="d in (data?.workload?.dates ?? [])" :key="sec.code+d" class="text-right">{{ workCell(sec.code, d) }}</td>
                  <td class="text-right font-bold">{{ cell(data?.workload?.totals_per_section?.[sec.code] ?? { patients: 0, reports: 0 }) }}</td>
                </tr>
              </tbody>
              <tfoot v-if="data?.workload?.sections?.length" class="bg-slate-100 dark:bg-slate-800">
                <tr class="font-bold">
                  <td class="sticky left-0 bg-slate-100 dark:bg-slate-800">Total</td>
                  <td v-for="d in (data?.workload?.dates ?? [])" :key="'t'+d" class="text-right">{{ cell(data?.workload?.totals_per_date?.[d] ?? { patients: 0, reports: 0 }) }}</td>
                  <td class="text-right">{{ cell(data?.workload?.grand_total ?? { patients: 0, reports: 0 }) }}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
