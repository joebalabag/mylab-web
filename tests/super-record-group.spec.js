// Playwright scenarios for the super-admin Record Group (multi-tenant payment)
// modal — v2 renewal flow. Covers the five behaviors called out in the spec:
// N=1 single-tenant block, N≥2 allocations, custom-split indicator + Reset,
// disabled "no current plan" option, and server-error row highlight.

import { test, expect } from '@playwright/test'
import { mockApi } from './fixtures.js'

const FAKE_SUPER_USER = {
  uuid: 'super-admin-uuid',
  username: 'superadmin',
  name: 'Super Admin',
  email: 'owner@platform.local',
  role: 'SuperAdmin',
  type: 'admin',
}

// Five fake tenants across two owners + one disabled (no current plan).
const FAKE_TENANTS = [
  { uuid: 't-1', display_name: 'JGN Hinigaran', store_code: 'JGN-HIN',
    owner: { uuid: 'own-1', name: 'JGN', business_name: 'JGN Enterprises' },
    current_subscription_plan_uuid: 'plan-basic',
    current_subscription_plan_amount: 199,
    current_subscription_expiry: '2027-03-15T00:00:00+08:00' },
  { uuid: 't-2', display_name: 'JGN Bago', store_code: 'JGN-BAG',
    owner: { uuid: 'own-1', name: 'JGN', business_name: 'JGN Enterprises' },
    current_subscription_plan_uuid: 'plan-basic',
    current_subscription_plan_amount: 199,
    current_subscription_expiry: '2027-04-10T00:00:00+08:00' },
  { uuid: 't-3', display_name: 'Solo Lab', store_code: 'SOLO',
    owner: null,
    current_subscription_plan_uuid: 'plan-pro',
    current_subscription_plan_amount: 349,
    current_subscription_expiry: '2027-02-28T00:00:00+08:00' },
  { uuid: 't-4', display_name: 'New Lab (no plan)', store_code: 'NOPLAN',
    owner: null,
    current_subscription_plan_uuid: null,
    current_subscription_plan_amount: 0,
    current_subscription_expiry: null },
]

const FAKE_PLANS = [
  { uuid: 'plan-basic', code: 'BASIC-30', name: 'Basic Monthly',
    price: 199, days_duration: 30, status: 'active',
    days_warning_for_near_expiry: 5 },
  { uuid: 'plan-pro', code: 'PRO-60', name: 'Pro Bimonthly',
    price: 349, days_duration: 60, status: 'active',
    days_warning_for_near_expiry: 7 },
]

// seedAuth in fixtures.js uses the wrong localStorage keys for super-admin
// (super_token / super_user instead of pos_super_token / pos_super_user). Seed
// directly here so the super-admin router guard passes.
async function seedSuperAuth(page) {
  await page.addInitScript((user) => {
    localStorage.setItem('pos_super_token', 'fake-super-token')
    localStorage.setItem('pos_super_user', JSON.stringify(user))
  }, FAKE_SUPER_USER)
}

async function mockSuperApi(page, { recordGroupResponse } = {}) {
  await mockApi(page)   // catch-all for other endpoints

  // Tenant dashboard endpoint — return our 4 fakes.
  await page.route(/\/api\/tenant\/dashboard/, async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        response: { results: FAKE_TENANTS, total: FAKE_TENANTS.length },
        message: 'ok', status: 'success',
      }),
    })
  })

  // Subscription plans catalog.
  await page.route(/\/api\/subscription-plan\/dashboard/, async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        response: { results: FAKE_PLANS, total: FAKE_PLANS.length },
        message: 'ok', status: 'success',
      }),
    })
  })

  // Pending + history dashboards — return empty lists.
  await page.route(/\/api\/tenant-subscription-payment\/dashboard/, async (route) => {
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        response: { results: [], total: 0 },
        message: 'ok', status: 'success',
      }),
    })
  })

  // Record-group endpoint — fulfilled only if the test provides a response.
  if (recordGroupResponse) {
    await page.route(/\/api\/tenant-subscription-payment\/record-group/, async (route) => {
      await route.fulfill(recordGroupResponse)
    })
  }
}

// Helpers ------------------------------------------------------------------

// The multi-select trigger is a <div role="button"> containing a placeholder
// span. Click it by role (first match) to open the dropdown.
async function openTenantDropdown(page) {
  // Click the placeholder span — it's a child of the role=button trigger and
  // uniquely identifies the closed-state multi-select.
  await page.getByText('Pick one or more tenants…').click()
}

// Pick a tenant inside the open dropdown. The option is an actual <button>
// whose accessible name combines display_name + store_code.
async function pickTenant(page, name) {
  // The option button contains the display name as a child <span>, so a
  // name-based role locator matches (buttons with disabled attribute are still
  // locatable; we assert disabled separately).
  await page.getByRole('button', { name: new RegExp(name) }).click()
}

async function openRecordModal(page) {
  // The "+ Record payment" opener button has a leading "+". Match by regex
  // tolerant of whitespace and the leading symbol.
  await page.getByRole('button', { name: /Record payment/ }).first().click()
}

// Dismiss the tenant dropdown by clicking the modal's title bar — the
// dropdown closes on any outside mousedown. Escape doesn't close it (no
// keybinding wired up), and the dropdown overlays the modal body so other
// targets inside the modal body are covered by its listbox.
async function closeTenantDropdown(page) {
  await page.getByRole('heading', { name: 'Record Tenant Payment' }).click()
}

// --------------------------------------------------------------------------

test.describe('Super — Record multi-tenant payment (v2 renewal)', () => {
  test.beforeEach(async ({ page }) => {
    await seedSuperAuth(page)
  })

  test('N=1 with plan — Zone 2 hidden; Renewal details visible', async ({ page }) => {
    await mockSuperApi(page)
    await page.goto('/super/subscription-payments', { waitUntil: 'networkidle' })

    await openRecordModal(page)
    await openTenantDropdown(page)
    await pickTenant(page, 'Solo Lab')

    // Close the dropdown so the underlying modal content is in view.
    await closeTenantDropdown(page)

    // Zone 2 (per-tenant allocations table) must NOT be visible.
    await expect(page.getByText('Per-tenant allocations')).toHaveCount(0)
    // Zone 1b "Renewal details" IS visible.
    await expect(page.getByText('Renewal details')).toBeVisible()
    // Submit button copy is single-tenant.
    await expect(
      page.getByRole('button', { name: /^Record payment$/ })
    ).toBeVisible()
  })

  test('N≥2 — allocations appear, amounts default to grandfathered, submit copy flips', async ({ page }) => {
    await mockSuperApi(page)
    await page.goto('/super/subscription-payments', { waitUntil: 'networkidle' })

    await openRecordModal(page)
    await openTenantDropdown(page)
    await pickTenant(page, 'JGN Hinigaran')
    await pickTenant(page, 'JGN Bago')
    await closeTenantDropdown(page)

    await expect(page.getByText('Per-tenant allocations')).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Record payment for 2 tenants/ })
    ).toBeVisible()
    // Allocated-sum footer reads "Allocated: ₱398.00 / ₱398.00 ✓". Match the
    // inner emerald-green amount span by its distinctive class — scoping
    // this way skips both the chip ✓s in the dropdown trigger and the
    // ambiguity of selecting between the leaf vs wrapper ✓ nodes.
    await expect(page.locator('span.text-emerald-700', { hasText: /₱/ }).first())
      .toContainText('✓')
  })

  test('Editing one allocation triggers custom-split indicator and reveals Reset button', async ({ page }) => {
    await mockSuperApi(page)
    await page.goto('/super/subscription-payments', { waitUntil: 'networkidle' })

    await openRecordModal(page)
    await openTenantDropdown(page)
    await pickTenant(page, 'JGN Hinigaran')
    await pickTenant(page, 'JGN Bago')
    await closeTenantDropdown(page)

    // Edit the first per-row amount (Hinigaran).
    const rowInputs = page.locator('table input[type="number"]')
    await rowInputs.nth(0).fill('50')

    await expect(page.getByText('custom split', { exact: false })).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Reset to plan amounts/ })
    ).toBeVisible()

    // Clicking Reset hides the custom-split indicator and the Reset button.
    await page.getByRole('button', { name: /Reset to plan amounts/ }).click()
    await expect(page.getByText('custom split', { exact: false })).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: /Reset to plan amounts/ })
    ).toHaveCount(0)
  })

  test('Tenant with no current plan shows as greyed + badge, not selectable', async ({ page }) => {
    await mockSuperApi(page)
    await page.goto('/super/subscription-payments', { waitUntil: 'networkidle' })

    await openRecordModal(page)
    await openTenantDropdown(page)

    // "New Lab (no plan)" is rendered as a disabled <button> with a "No
    // current plan" badge.
    const noPlanOption = page.getByRole('button', { name: /New Lab/ })
    await expect(noPlanOption).toBeVisible()
    await expect(noPlanOption).toBeDisabled()
    await expect(page.getByText(/No current plan/)).toBeVisible()
  })

  test('Server error with blocking_tenant_uuid highlights the correct row', async ({ page }) => {
    await mockSuperApi(page, {
      recordGroupResponse: {
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          response: null,
          message: 'Tenant has a pending payment.',
          status: 400,
          blocking_tenant_uuid: 't-2',
          reason: 'pending_payment_exists',
        }),
      },
    })
    await page.goto('/super/subscription-payments', { waitUntil: 'networkidle' })

    await openRecordModal(page)
    await openTenantDropdown(page)
    await pickTenant(page, 'JGN Hinigaran')
    await pickTenant(page, 'JGN Bago')
    await closeTenantDropdown(page)

    await page.getByRole('button', { name: /Record payment for 2 tenants/ }).click()

    // JGN Bago is t-2 — its row should carry the rose highlight.
    const jgnBagoRow = page.locator('table tr').filter({ hasText: 'JGN Bago' })
    await expect(jgnBagoRow).toHaveClass(/bg-rose-50/)
    // Reason surfaces inside the inline error banner.
    await expect(page.getByText(/pending_payment_exists/)).toBeVisible()
  })
})
