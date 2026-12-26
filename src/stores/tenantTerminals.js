import { defineStore } from 'pinia'
import * as api from '../api/tenantTerminals'

const emptyFilters = () => ({
  tenant_uuid: '',
  keywords: '',
  status: []        // ['active','inactive']
})

export const useTenantTerminalsStore = defineStore('tenantTerminals', {
  state: () => ({
    items: [],
    total: 0,
    pageNumber: 0,
    pageSize: 0,
    filters: emptyFilters(),
    loading: false,
    error: null
  }),
  getters: {
    activeItems: (s) => s.items.filter((t) => t.status === 'active'),
    byUuid:      (s) => (uuid) => s.items.find((t) => t.uuid === uuid) || null
  },
  actions: {
    setFilters(patch) { this.filters = { ...this.filters, ...patch } },
    resetFilters()    { this.filters = emptyFilters() },

    async fetch(overrides = {}) {
      this.loading = true
      this.error = null
      try {
        const merged = { ...this.filters, ...overrides }
        const query = {
          tenant_uuid: merged.tenant_uuid || undefined,
          keywords:    merged.keywords    || undefined,
          status:      merged.status?.length ? merged.status : undefined,
          page_number: overrides.page_number ?? 0,
          page_size:   overrides.page_size   ?? 0
        }
        const res = await api.listTenantTerminals(query)
        this.items      = Array.isArray(res?.results) ? res.results : []
        this.total      = res?.total ?? this.items.length
        this.pageNumber = res?.page_number ?? 0
        this.pageSize   = res?.page_size ?? 0
        return res
      } catch (e) {
        this.error = e?.message || 'Failed to load terminals'
        throw e
      } finally {
        this.loading = false
      }
    },

    async view(uuid) {
      return api.viewTenantTerminal(uuid)
    },

    async create(payload) {
      const created = await api.createTenantTerminal(payload)
      if (created?.uuid) {
        this.items.unshift(created)
        this.total += 1
      }
      return created
    },

    async update(uuid, patch) {
      const updated = await api.updateTenantTerminal(uuid, patch)
      if (updated?.uuid) {
        const idx = this.items.findIndex((t) => t.uuid === uuid)
        if (idx >= 0) this.items[idx] = { ...this.items[idx], ...updated }
      }
      return updated
    },

    async setStatus(uuid, status) {
      const updated = await api.setTenantTerminalStatus(uuid, status)
      if (updated?.uuid) {
        const idx = this.items.findIndex((t) => t.uuid === uuid)
        if (idx >= 0) this.items[idx] = { ...this.items[idx], ...updated }
      }
      return updated
    },

    async remove(uuid) {
      await api.deleteTenantTerminal(uuid)
      const before = this.items.length
      this.items = this.items.filter((t) => t.uuid !== uuid)
      if (this.items.length < before) this.total = Math.max(0, this.total - 1)
      return true
    }
  }
})
