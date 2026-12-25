import { defineStore } from 'pinia'

// Stub store — holds today's opening-float record per (terminal, cashier, date)
// in memory + localStorage until the backend `cashier-cash-on-hand` module
// lands. Swapping to real API calls later only touches the action bodies.

const keyFor = ({ tenantUuid, terminalUuid, userUuid, date }) =>
  `mylab.cashOnHand.${tenantUuid || 'default'}.${terminalUuid || 'none'}.${userUuid || 'anon'}.${date || 'today'}`

function todayISO() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function readStored(key) {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch (_) {
    return null
  }
}
function writeStored(key, value) {
  try {
    if (!value) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch (_) {
    /* private mode — proceed in-memory only */
  }
}

export const useCashOnHandStore = defineStore('cashOnHand', {
  state: () => ({
    current: null, // today's open row for (terminal, cashier, today) — null when none
    loading: false,
    saving: false,
    error: '',
    lastKey: ''
  }),
  getters: {
    isOpen: (s) => !!s.current && (s.current.status || 'open') === 'open',
    openingAmount: (s) => Number(s.current?.opening_cash) || 0,
    uuid: (s) => s.current?.uuid || null,
    note: (s) => s.current?.note || ''
  },
  actions: {
    // Pull today's row for the active (terminal, cashier). Short-circuits on
    // the same key so re-mounts don't thrash.
    async fetchForToday({ tenantUuid, terminalUuid, userUuid }) {
      const date = todayISO()
      const key = keyFor({ tenantUuid, terminalUuid, userUuid, date })
      if (key === this.lastKey && this.current) return this.current
      this.loading = true
      this.error = ''
      try {
        await new Promise((r) => setTimeout(r, 60))
        const stored = readStored(key)
        this.current = stored || null
        this.lastKey = key
        return this.current
      } finally {
        this.loading = false
      }
    },
    // Declare the opening float. Persists immediately so a page reload
    // doesn't re-trigger the blocking modal.
    async open({ tenantUuid, terminalUuid, userUuid, opening_cash, note }) {
      const date = todayISO()
      const key = keyFor({ tenantUuid, terminalUuid, userUuid, date })
      this.saving = true
      this.error = ''
      try {
        await new Promise((r) => setTimeout(r, 100))
        const row = {
          uuid: 'stub-coh-' + Date.now().toString(36),
          tenant_uuid: tenantUuid || null,
          terminal_uuid: terminalUuid || null,
          user_uuid: userUuid || null,
          business_date: date,
          opening_cash: Number(opening_cash) || 0,
          note: note || null,
          status: 'open',
          created_at: new Date().toISOString()
        }
        this.current = row
        this.lastKey = key
        writeStored(key, row)
        return row
      } catch (e) {
        this.error = e?.message || 'Failed to open cash on hand'
        throw e
      } finally {
        this.saving = false
      }
    },
    // Adjust the opening amount on an already-open row (quick top-up).
    async update(uuid, { opening_cash, note }) {
      if (!uuid || !this.current || this.current.uuid !== uuid) {
        throw new Error('No open cash-on-hand row to update')
      }
      this.saving = true
      try {
        await new Promise((r) => setTimeout(r, 80))
        const next = {
          ...this.current,
          opening_cash: Number(opening_cash) || 0,
          note: note ?? this.current.note,
          updated_at: new Date().toISOString()
        }
        this.current = next
        writeStored(this.lastKey, next)
        return next
      } finally {
        this.saving = false
      }
    },
    // End-of-shift close — stamps the closing cash and flips status so the
    // same key can't re-open without a fresh business_date.
    async close({ closing_cash, close_note }) {
      if (!this.current?.uuid) throw new Error('No open shift to close')
      this.saving = true
      try {
        await new Promise((r) => setTimeout(r, 80))
        const next = {
          ...this.current,
          status: 'closed',
          closing_cash: Number(closing_cash) || 0,
          close_note: close_note || null,
          closed_at: new Date().toISOString()
        }
        this.current = next
        writeStored(this.lastKey, next)
        return next
      } finally {
        this.saving = false
      }
    },
    // Clear local state — called when the active terminal changes so we
    // don't carry a stale opening amount from a different station.
    reset() {
      this.current = null
      this.lastKey = ''
      this.error = ''
    }
  }
})
