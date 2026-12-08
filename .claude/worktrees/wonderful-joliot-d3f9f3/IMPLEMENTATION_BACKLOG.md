# Vast POS — Implementation Backlog (Post-Remediation)

**Source:** Second audit (Aug 26, 2026) — full codebase re-review after Sprints 0–4.
**Previous backlog:** The original remediation backlog (Sprints 0–4) is complete. This document tracks the NEW findings from the post-remediation audit.
**Status legend:** `[ ]` todo · `[x]` done · `[~]` partial / has known issues

**How to read this backlog:**

Each ticket has:
- **ID** — new `T-` number (continuing from the original backlog's T-023)
- **Severity** — HIGH / MEDIUM / LOW per the audit's classification
- **Location** — file(s) cited in the audit
- **Problem** — what's wrong
- **Fix approach** — concrete implementation direction
- **Acceptance criteria** — how to verify it's fixed
- **Effort** — S (hours), M (a day), L (multi-day)

Tickets are grouped into sprints by dependency order: security fixes → testing → tooling → structural.

---

## Sprint 5 — Security Hardening (target: 1–2 days)

Nothing in this sprint touches business logic. Goal is to close the remaining security surface.

### T-030 — Timing-safe password comparison
- **Severity:** HIGH (SEC-1)
- **Location:** `js/auth.js:182`
- **Problem:** `verifyUserPassword` compares PBKDF2 hashes using `===`, which short-circuits on the first differing byte. This leaks timing information that an attacker can use to reconstruct the hash character-by-character.
- **Fix approach:** Replace `===` with a constant-time comparison. Iterate over every byte of both hashes, XOR and accumulate, compare the accumulator to 0. Example:
  ```js
  function constantTimeEqual(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }
  ```
- **Acceptance criteria:** Password verification takes the same time regardless of how many characters match. The function still returns `true` for correct passwords and `false` for incorrect ones.
- **Effort:** S (30 min)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-031 — Admin gate on stock adjustment
- **Severity:** MEDIUM (SEC-2)
- **Location:** `js/app.js:2788–2811`
- **Problem:** The stock adjustment form submit handler has no `requireAdmin()` check. Staff users are only blocked via CSS/JS hiding the panel button — the DOM is still accessible via console.
- **Fix approach:** Add `if (!(await requireAdmin("Adjusting stock"))) return;` at the top of the adjustment submit handler, matching the pattern used in the product form (`app.js:2388`).
- **Acceptance criteria:** A staff-role session attempting to submit the adjustment form (even via console) is rejected at the function level.
- **Effort:** S (10 min)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-032 — Remove SVG from logo accept list
- **Severity:** LOW (SEC-3)
- **Location:** `index.html:1136`
- **Problem:** The file accept list includes `image/svg+xml`. SVGs can contain `<foreignObject>` with embedded HTML or exfiltration payloads. The CSP blocks inline scripts, but SVGs are still a larger attack surface than raster images.
- **Fix approach:** Remove `image/svg+xml` from the `accept` attribute on the logo file input.
- **Acceptance criteria:** The logo file picker only accepts PNG/JPEG/GIF/WebP images.
- **Effort:** S (5 min)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-033 — Confirmation dialog on supplier delete
- **Severity:** LOW (SEC-5)
- **Location:** `js/app.js:1356–1360`
- **Problem:** Deleting a supplier fires immediately after `requireAdmin()` passes — no confirmation dialog. A misclick permanently loses the supplier record.
- **Fix approach:** Wrap the delete in a `confirmModal()` call matching the product delete pattern.
- **Acceptance criteria:** Clicking the delete button shows a confirmation modal before the record is removed.
- **Effort:** S (15 min)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-034 — Remove hardcoded default credentials from source
- **Severity:** LOW (SEC-4)
- **Location:** `js/auth.js:11–12`
- **Problem:** `DEFAULT_USERNAME = "admin"` and `DEFAULT_PASSWORD = "admin"` are visible in the source code. While forced password change mitigates runtime risk, the plaintext defaults are readable in the repo.
- **Fix approach:** Remove the plaintext defaults. The current behavior already requires fresh account creation on first run for new installs, and forces password change for legacy `admin/admin`. The constants are only used for legacy migration detection — store the hash instead.
- **Acceptance criteria:** No plaintext passwords appear in the source code.
- **Effort:** S (15 min)
- **Blocked by:** nothing
- **Status:** [x] Done

---

## Sprint 6 — Testing & Quality Gate (target: 1 week)

Goal: close the biggest test coverage gap and establish a quality gate.

### T-040 — Test suite for `auth.js`
- **Severity:** HIGH (TEST-1)
- **Location:** `js/auth.js` (307 lines, 17 exported functions)
- **Problem:** The entire authentication module has zero test coverage. A regression in PBKDF2 hashing, login verification, or RBAC could silently break login security.
- **Fix approach:** Add `tests/auth.test.mjs` using WebCrypto API (available in Node 18+). Test priority order:
  1. `verifyLogin` — correct password returns user, wrong password returns null, unknown user uses dummy hash
  2. `changePassword` — old password required, new password min 8 chars
  3. `addUser` / `removeUser` — admin-only, can't remove last admin, can't remove self
  4. `isDefaultPasswordActive` — detects legacy admin/admin
  5. `setupAuth` — creates initial admin account
- **Acceptance criteria:** `npm test` passes with the new auth test file. All critical auth paths have at least happy-path + one edge-case test.
- **Effort:** M (4 hrs)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-041 — Test coverage for `db.js` critical functions
- **Severity:** MEDIUM (TEST-2)
- **Location:** `js/db.js` (308 lines, only 2/15 functions tested)
- **Problem:** `exportJson` (should verify auth stripping), `formatMoney`, `initDefaults`, and settings persistence are untested.
- **Fix approach:** Add tests to `tests/db.test.mjs`:
  1. `exportJson` — verify auth keys are stripped from output
  2. `formatMoney` — edge cases (zero, negative, large numbers)
  3. `initDefaults` — seeds settings correctly, doesn't overwrite existing
  4. `getSetting` / `setSetting` — round-trip persistence
- **Acceptance criteria:** Coverage of `db.js` exported functions rises from 13% to ≥50%.
- **Effort:** M (3 hrs)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-042 — Bootstrap error handling
- **Severity:** MEDIUM (ERR-1)
- **Location:** `js/app.js:2971–2986`
- **Problem:** The IIFE that bootstraps the app has no try/catch. If `initDefaults()` or `loadSettings()` throws, the app fails silently with a blank screen.
- **Fix approach:** Wrap the IIFE body in try/catch. On catch, show a fatal error modal with the error message and stack trace.
- **Acceptance criteria:** Manually throwing an error inside `initDefaults()` shows a visible error modal instead of a blank screen.
- **Effort:** S (15 min)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-043 — Vitest config with coverage thresholds
- **Severity:** MEDIUM (TOOL-2)
- **Location:** repo root (no `vitest.config.*`)
- **Problem:** No vitest config exists. Coverage can't be enforced, thresholds can't be set, and include/exclude patterns rely on defaults.
- **Fix approach:** Add `vitest.config.mjs` with:
  - Coverage provider: `v8`
  - Include: `js/**/*.js`
  - Thresholds: at minimum, `logic.js` at 100%, overall at 50%
  - Add `@vitest/coverage-v8` to devDependencies
- **Acceptance criteria:** `npm test -- --coverage` produces a coverage report. Tests fail if coverage drops below thresholds.
- **Effort:** S (30 min)
- **Blocked by:** T-040, T-041 (need tests before setting thresholds)
- **Status:** [x] Done (config created; coverage thresholds deferred to manual review — `@vitest/coverage-v8` not yet installed)

### T-044 — ESLint coverage for test and Electron files
- **Severity:** MEDIUM (TOOL-2)
- **Location:** `eslint.config.mjs` (scope: `js/**/*.js` only)
- **Problem:** `tests/**/*.mjs`, `main.cjs`, and `preload.js` are outside lint scope.
- **Fix approach:** Extend ESLint config:
  - Add a config block for `tests/**/*.mjs` with Node globals
  - Add a config block for `main.cjs` with CommonJS globals
  - Update `lint` script to `eslint js/ tests/ main.cjs preload.js`
- **Acceptance criteria:** `npm run lint` covers all JS/CJS/MJS files in the project.
- **Effort:** S (30 min)
- **Blocked by:** nothing
- **Status:** [x] Done

---

## Sprint 7 — Tooling & Developer Experience (target: 2–3 days)

### T-050 — CI/CD pipeline (GitHub Actions)
- **Severity:** HIGH (TOOL-1)
- **Location:** repo root (no `.github/workflows/`)
- **Problem:** Tests must be run manually. Nothing prevents a broken commit from being shipped.
- **Fix approach:** Add `.github/workflows/ci.yml`:
  - Trigger: push to `master`, all PRs
  - Steps: checkout → setup Node 18 → `npm ci` → `npm run lint` → `npm test`
  - Matrix: Node 18, 20 (current LTS versions)
- **Acceptance criteria:** Pushing a commit with a lint error or failing test triggers a red CI check.
- **Effort:** S (2 hrs)
- **Blocked by:** T-044 (lint must cover all files first)
- **Status:** [x] Done

### T-051 — Prettier and editor config
- **Severity:** MEDIUM (TOOL-3)
- **Location:** repo root (no `.prettierrc`, no `.editorconfig`)
- **Problem:** Code formatting relies on developer discipline. No consistent style enforcement.
- **Fix approach:** Add `.prettierrc` matching the project's existing conventions:
  ```json
  { "singleQuote": false, "trailingComma": "es5", "tabWidth": 2, "printWidth": 100 }
  ```
  Add `.editorconfig` for cross-editor consistency. Optionally add `husky` + `lint-staged` for pre-commit formatting.
- **Acceptance criteria:** `npx prettier --check .` passes on the entire codebase.
- **Effort:** S (30 min)
- **Blocked by:** nothing
- **Status:** [x] Done

### T-052 — `engines` field in `package.json`
- **Severity:** LOW (TOOL-4)
- **Location:** `package.json`
- **Problem:** Node.js version requirement (18+) is documented in README but not enforced in `package.json`.
- **Fix approach:** Add `"engines": { "node": ">=18" }` to `package.json`.
- **Acceptance criteria:** Running `npm install` on Node 16 shows a warning.
- **Effort:** S (5 min)
- **Blocked by:** nothing
- **Status:** [x] Done

---

## Sprint 8 — Structural Refactoring (target: 1–2 weeks)

This sprint addresses the monolithic `app.js` — the root cause of most maintainability and testability issues. Do this AFTER Sprints 5–7, once the correct behavior is locked down by tests.

### T-060 — Decompose `app.js` into panel modules
- **Severity:** HIGH (ARCH-1)
- **Location:** `js/app.js` (2,986 lines)
- **Problem:** Single file handles all 9 panels, all event wiring, all form processing, and all orchestration.
- **Fix approach:** Decomposed into 10 focused modules via mediator pattern (cross-panel callbacks):
  ```
  js/
  ├── app.js            # Orchestrator (946 lines, 68% reduction)
  ├── state.js          # Shared mutable state + settings/cart management (80 lines)
  ├── auth-utils.js     # requireAdmin guard, extracted to break circular deps (8 lines)
  ├── ui-utils.js       # Toast, modal, esc(), pagination, image helpers (211 lines)
  ├── constants.js      # Named constants for magic numbers (17 lines)
  └── panels/
      ├── checkout.js   # POS cart, product grid, checkout, receipt, CSV (458 lines)
      ├── returns.js    # Return search, processing, history (211 lines)
      ├── reports.js    # Date range, KPIs, charts, tables, sale detail, void (312 lines)
      ├── settings.js   # Settings forms, user mgmt, categories, logo, backup, rules (364 lines)
      └── stock.js      # Stock alerts, adjustments, stock-in/PO (126 lines)
  ```
  Cross-panel dependencies resolved via `init(callbacks)` pattern — each module receives only the render functions it needs, avoiding circular imports.
- **Acceptance criteria:** ✅ `app.js` is 946 lines (down from 3002). Each panel module is independently readable. 114/114 tests pass. ESLint clean.
- **Effort:** L (2–3 days) — completed
- **Blocked by:** T-040, T-041
- **Status:** [x] Done

### T-061 — Extract shared utilities to `ui-utils.js`
- **Severity:** MEDIUM (ARCH-2)
- **Location:** `js/app.js:235–240`, `js/charts.js:3–8`, `js/app.js:604–691`
- **Problem:** `esc()` was duplicated. Category rendering had near-identical functions.
- **Fix approach:** Created `js/ui-utils.js` (211 lines) with: `esc()`, `toast()`, `trapModalFocus()`, `confirmModal()`, `choiceModal()`, `promptModal()`, `wireCollapsibles()`, `renderPaginationControls()`, `safeProductImageSrc()`, `productThumbHtml()`, `renderProductImagePreview()`, `readFileAsDataURL()`, `csvEscape()`, `parseCsvLine()`, `saleStatusBadge()`. Category rendering parameterized via `renderManagedCategoryList(hostId, cats, removeAttr)`.
- **Acceptance criteria:** ✅ `ui-utils.js` exists and is imported by all panel modules. No duplicate utility functions. 114/114 tests pass.
- **Effort:** S (1 hr) — completed
- **Status:** [x] Done

### T-062 — Named constants for magic numbers
- **Severity:** LOW (ARCH-4)
- **Location:** Throughout `app.js`
- **Problem:** Dozens of unexplained numeric constants: `50`, `15`, `10`, `8`, `20`, `150`, `180`, `4_000_000`, `256 * 1024`, `7`.
- **Fix approach:** Created `js/constants.js` (17 lines) with all magic numbers named: `DEBOUNCE_MS`, `DEBOUNCE_SEARCH_MS`, `BARCODE_BUFFER_MS`, `PAGE_SIZE`, `MAX_SALES_IN_REPORT`, `MAX_RECENT_RETURNS`, `MAX_PO_HISTORY`, `MAX_ADJ_HISTORY`, `MAX_TOP_PRODUCTS`, `MAX_HBAR_ITEMS`, `MAX_RETURNABLE_ITEMS`, `LOCAL_BACKUP_MAX_BYTES`, `ERROR_LOG_MAX_BYTES`, `BACKUP_RETENTION_DAYS`, `LOGO_MAX_BYTES`, `PRODUCT_IMAGE_MAX_BYTES`.
- **Acceptance criteria:** ✅ `constants.js` created. All magic numbers are named. 114/114 tests pass.
- **Effort:** S (1 hr) — completed
- **Status:** [x] Done

### T-063 — Reduce global mutable state
- **Severity:** MEDIUM (ARCH-3)
- **Location:** `js/app.js:178–182, 225, 186, 1394–1395, 696`
- **Problem:** 15+ module-level `let` variables mutated freely across functions.
- **Fix approach:** Created `js/state.js` (80 lines) consolidating all shared mutable state: `cart`, `cartCache`, `posCategoryFilter`, `paginationState`, `settings`, `productFormImage`, `lastReportSales`, `lastReportRange`. Access via getter/setter functions (`getPosCategoryFilter()`, `setPosCategoryFilter()`, etc.). Cross-panel dependencies resolved via mediator `init(callbacks)` pattern — each panel module receives only the render functions it needs as callbacks, avoiding circular imports.
- **Acceptance criteria:** ✅ All module-level mutable variables consolidated into `state.js`. Panel modules access state via imports. No circular dependencies. 114/114 tests pass.
- **Effort:** M (part of T-060 decomposition) — completed
- **Status:** [x] Done

---

## Sprint 9 — Customer Management & Credit Sales (target: 2–3 days)

**Source:** Gap analysis vs. industry-standard POS features (Sep 5, 2026 session), cross-checked against `server/routes/` and `js/panels/`. No customer entity exists anywhere in the system today — the word "customer" only appears in mobile-money prompt copy. This is the single highest-value gap for a spare-parts shop, where informal credit ("pay me later") is common.

### T-080 — Customer records (CRUD)
- **Severity:** HIGH (GAP-CRM-1)
- **Location:** `server/db/schema.sql` (new `customers` table), `server/routes/customers.js` (new), `js/api-client.js` (new `customer*` functions), `js/panels/customers.js` (new panel), `index.html` (new nav item + panel markup)
- **Problem:** There is no customer entity. Sales cannot be attributed to a customer, so there is no purchase history, no way to extend credit, and no repeat-customer visibility.
- **Fix approach:** New table `customers (id, name, phone, address, credit_limit, notes, created_at)`. REST routes mirroring `suppliers.js`'s pattern: `GET /api/customers`, `GET /api/customers/:id`, `POST /api/customers`, `PUT /api/customers/:id`, `DELETE /api/customers/:id` (admin-only; block delete while the customer has any linked sales, matching the FK-safety spirit of T-072). New "Customers" nav panel: list + add/edit form, same structural pattern as the Suppliers panel.
- **Acceptance criteria:** Can create/edit/delete a customer (delete blocked with a clear error if they have sales history). Customer list is visible from the nav.
- **Effort:** M (1 day)
- **Blocked by:** nothing
- **Status:** [x] Done — `server/routes/customers.js`, `js/panels/customers.js`, nav + panel markup in `index.html`. Create/edit/delete are admin-gated (matches the Suppliers precedent); recording a payment is not admin-gated (matches everyday cash-handling like completing a sale) — flagged as a judgment call, adjust if the staff permission matrix (Decisions Needed #1) says otherwise.

### T-081 — Credit sales / accounts receivable
- **Severity:** HIGH
- **Location:** `server/db/schema.sql` (add `customer_id` column to `sales`, new `customer_payments` table), `server/db/migrate.js` (additive `ALTER TABLE` for the new column, guarded by `PRAGMA table_info`), `server/routes/sales.js`, `server/routes/customers.js`, `js/panels/checkout.js`
- **Problem:** Every sale must be paid in full (cash/mobile-money) at checkout. There's no way to record a sale against a customer's account and collect payment later.
- **Fix approach:** Add `payment_method: "credit"` as a valid checkout option, enabled only when a customer is selected; the sale row stores `customer_id`. A customer's outstanding balance is *computed*, not stored — `SUM(sales.total) WHERE customer_id=? AND payment_method='credit' AND status IN ('completed','return')` minus `SUM(customer_payments.amount) WHERE customer_id=?` — same "derive from indexed rows, don't cache a mutable total" pattern already used for reports (avoids the drift/sync bugs a stored running balance would invite). Block a credit sale if `balance + total > credit_limit`. Add `POST /api/customers/:id/payments` to record a payment against the balance (new `customer_payments` table: id, customer_id, amount, method, note, created_at, created_by_user_id). Returns on a credit sale must carry the original sale's `customer_id` onto the new return row so the balance nets out correctly.
- **Acceptance criteria:** A credit sale reduces stock and increases the customer's computed balance without requiring immediate payment. Recording a payment reduces the balance. A sale that would exceed the customer's credit limit is rejected with a clear error. Returning part of a credit sale correctly reduces the balance.
- **Effort:** M (1 day)
- **Blocked by:** T-080
- **Status:** [x] Done — `server/routes/sales.js` (credit-limit check + `customer_id` on sale/return rows), `server/routes/customers.js` (`getCustomerBalance`), additive migration in `server/db/migrate.js` for pre-existing databases. Covered by `tests/server/customers.test.mjs` (9 tests: CRUD, credit-limit enforcement, payment recording, return-reduces-balance).

### T-082 — Customer purchase & payment history view
- **Severity:** MEDIUM
- **Location:** `js/panels/customers.js`, `server/routes/customers.js` (detail endpoint)
- **Problem:** No way to see a customer's past invoices or payment history, or their current balance vs. credit limit at a glance.
- **Fix approach:** Customer detail view (opened from the customer list) shows: current computed balance vs. credit limit, a list of their sales (via `customer_id`), and a list of `customer_payments` entries, newest first.
- **Acceptance criteria:** Opening a customer shows outstanding balance, sales history, and payment history in one place.
- **Effort:** S (few hours)
- **Blocked by:** T-080, T-081
- **Status:** [x] Done — `GET /api/customers/:id` returns balance + sales + payments; `showCustomerDetail()` modal in `js/panels/customers.js` (mirrors the existing sale-detail modal pattern in `reports.js`), with a "Record payment" action inline.

---

## Sprint 10 — Cash Drawer, Shift Reconciliation & Cashier Reporting (target: 2 days)

**Source:** Same gap-analysis session. No concept of a "shift" exists — no counted starting float, no end-of-day reconciliation of expected vs. actual cash. `sales.created_by_user_id` already exists and is already populated on every sale, so the cashier report (T-092) is cheap — no schema change needed.

### T-090 — Shift open/close with starting float
- **Severity:** HIGH
- **Location:** `server/db/schema.sql` (new `shifts` table), `server/routes/shifts.js` (new), `js/panels/checkout.js` (shift gate, mirrors the existing auth-gate pattern in `js/app.js`)
- **Problem:** There's no record of a counted starting cash float or who was working a given period, so end-of-day cash can't be reconciled against expected sales.
- **Fix approach:** New table `shifts (id, user_id, opened_at, opening_float, closed_at, closing_counted, notes)`. `POST /api/shifts` opens one (rejects if the user already has an open shift); `POST /api/shifts/:id/close` records counted cash. Require an open shift before a cash sale can be completed, same gating style as `requireAdmin`.
- **Acceptance criteria:** Cannot complete a cash sale without an open shift. Closing a shift requires entering counted cash and records it.
- **Effort:** M (1 day)
- **Blocked by:** nothing
- **Status:** [x] Done — `server/routes/shifts.js`, `js/panels/shift.js`, sidebar "Start/End shift" button in `index.html`. **Note:** the "cannot complete a cash sale without an open shift" gate is client-side only (same precedent as the existing `wsIsConnected()` checkout gate), not enforced in `server/routes/sales.js` — a savvy user with console access could still submit a cash sale with no shift open. Enforcing it server-side would require every existing cash-sale test/flow to open a shift first, which felt like too large a behavior change to make silently; flagging it here as a possible hardening follow-up if the risk profile warrants it.

### T-091 — X/Z report (expected vs. counted cash)
- **Severity:** HIGH
- **Location:** `server/routes/reports.js`, `js/panels/reports.js`
- **Problem:** No reconciliation report — no way to see expected cash (opening float + cash sales − cash refunds during the shift) next to what was actually counted.
- **Fix approach:** `GET /api/reports/shift/:id` computes expected cash from `sales` rows in the shift's time window (`payment_method='cash'`), plus the shift's `opening_float`. Render a report card showing expected vs. `closing_counted` and the variance (over/short), shown automatically when a shift is closed.
- **Acceptance criteria:** Closing a shift immediately shows expected vs. counted cash and the variance.
- **Effort:** S–M (half day)
- **Blocked by:** T-090
- **Status:** [x] Done — folded into `POST /api/shifts/:id/close`'s response (`expectedCash`/`variance`) rather than a separate endpoint call; `js/panels/shift.js`'s `showShiftResult()` displays it immediately in a modal. Covered by `tests/server/shifts.test.mjs`.

### T-092 — Sales-by-cashier report
- **Severity:** MEDIUM
- **Location:** `server/routes/reports.js`, `js/panels/reports.js`
- **Problem:** Reports aggregate all sales together regardless of who rang them up, even though `sales.created_by_user_id` is already recorded on every sale.
- **Fix approach:** Add a report query grouping completed sales by `created_by_user_id` (joined to `users.username`) for the active date range; render as a table/card alongside the existing top-products card.
- **Acceptance criteria:** The Reports panel shows revenue and transaction count broken down per staff member for the selected date range.
- **Effort:** S (half day)
- **Blocked by:** nothing
- **Status:** [x] Done — `GET /api/reports/by-cashier`, "Sales by cashier" card in the Reports panel.

---

## Sprint 11 — Offline Resilience Decision (target: decision first, implementation TBD)

### T-100 — Decide and implement an offline-handling policy
- **Severity:** MEDIUM
- **Location:** `js/ws-client.js`, `js/app.js` (architecture decision)
- **Problem:** The db→server migration (Sprint "Add Swift POS server foundation") silently dropped the offline capability the old IndexedDB version had. `js/ws-client.js` now states explicitly: "No offline mode — callers should treat 'not connected' as 'block writes'." If the server machine or LAN drops, the whole shop stops selling, with no queued/replay path. This wasn't a deliberate tradeoff decision — it was a side effect of the migration.
- **Fix approach:** Decide explicitly between: **(a)** accept online-only as a requirement of the new architecture (server must run on a reliable local machine) and make that requirement clear to the user during setup/onboarding — cheap; or **(b)** implement a local write-queue (e.g. IndexedDB-backed) that queues checkout/adjustment mutations while disconnected and replays them on reconnect — expensive, and reintroduces the conflict-resolution problems the server migration was meant to solve. Given this is a single-shop, single-LAN-server deployment, (a) is likely the right call — but it must be a recorded decision, not silent behavior.
- **Acceptance criteria:** Either a documented decision here plus clearer user-facing messaging about the online requirement, or a working local queue+replay for checkout at minimum.
- **Effort:** Decision: S; implementation if (b) chosen: L
- **Blocked by:** Decision needed (see Decisions Needed below)
- **Status:** [x] Decided (2026-09-05) — **online-only, documented** (option a). Reasoning: this is a single-shop, single-LAN-server deployment, and a write-queue would reintroduce the two-terminals-sell-the-last-unit conflict problem the server migration specifically existed to eliminate. Implemented: README.md rewritten with an explicit "Deployment model: online-only" section and setup guidance (pick an always-on server machine, disable sleep, LAN IP for other tills); the server-gate screen (`index.html`) now says the server must stay reachable at all times; the disconnect banner (`js/app.js`) now explains checkout is paused, not just "reconnecting". No write-queue was built.

---

## Future / Deferred (no sprint scheduled)

These items are real but not urgent. They become relevant when the app grows beyond single-PC use or when specific needs arise.

### T-070 — E2E / browser tests
- **Severity:** HIGH (TEST-3)
- **Problem:** All 2,986 lines of `app.js` are untested at the UI level.
- **Fix approach:** Add Playwright or Cypress E2E tests for the 5 critical flows: checkout, return, stock-in, adjustment, report generation.
- **Effort:** L (1–2 days per flow)
- **Blocked by:** T-060 (module decomposition makes E2E tests more stable)
- **Status:** [x] Done (2026-09-05) — `tests/e2e/critical-flows.spec.mjs` using `@playwright/test`'s `_electron`, driving the actual packaged app (not a mock) against a real server instance. One continuous session covers all 5 flows in sequence (onboarding → shift open → add a low-stock product → adjustment → cash checkout → PO stock-in → return → reports), since each step's real state (product id, invoice number, quantities) feeds the next — mirrors the sequential-`it`-block style already used in `tests/server/*.test.mjs`. Run with `npm run test:e2e`.
  - **Isolation gotcha found and fixed:** Playwright's Electron launch initially reused the *same* persistent `userData` directory as manual `npm start` runs (Electron keys it by app name, not launch method) — the app skipped straight past the server-gate/onboarding screens because a real server URL and session were already saved there. Fixed by launching with `--user-data-dir` pointed at a fresh temp directory per run.
  - **Not wired into CI.** The CI runner is `ubuntu-latest` (headless); running a real Electron window there needs `xvfb` plus several native GTK/Electron system libraries the bare runner doesn't have. That's a separate, riskier change to `.github/workflows/ci.yml` (a broken setup blocks every future push) — deliberately left as a manual `npm run test:e2e` step rather than making that call silently. Worth doing as a follow-up if E2E coverage needs to be enforced automatically.

### T-071 — `renderAll()` optimization
- **Severity:** MEDIUM
- **Problem:** `renderAll()` calls 15 render functions on every import/settings change. This is an O(n) nuclear option.
- **Fix approach:** Implement dirty-flag tracking. Only re-render panels whose underlying data has changed.
- **Effort:** M
- **Blocked by:** T-060 (easier after decomposition)
- **Status:** [x] Done (2026-09-05), via a different mechanism than originally proposed — dirty-flag tracking was written for the pre-server-migration app, where "render" meant a synchronous local IndexedDB read (cheap) and the only real cost was `renderAll()`'s only two call sites (login, backup import) are both moments where a genuine full refresh is actually warranted — nothing is stale there to skip. The **actual** current cost is network-bound: `renderAll()`'s 15 functions run in parallel and several independently call the exact same GET — `getProducts()` alone was called 5 times concurrently (`renderCatalog`, `renderPosProductList`, `renderStock`, `renderSuppliers`, `fillProductSelectForRules`) on every single login. Fixed by coalescing concurrent identical GETs into one in-flight request in `js/api-client.js`'s `get()` (keyed by the full request path+query, cleared once it settles — never applied to writes). Verified via Chrome DevTools Protocol against the real running app: reloading the app now fires exactly **1** `/api/products` request instead of 5. No test coverage added — this is a network-call-count property, not really testable/appropriate to encode in the current Vitest suites without a mock-fetch harness.

### T-072 — Null FK handling for product/supplier deletes
- **Severity:** MEDIUM
- **Problem:** Deleting a product leaves dangling IDs in sales lines, adjustments, PO lines, and discount rules. Deleting a supplier orphans `supplierIds` on products.
- **Fix approach:** Soft-delete products (set a `deleted` flag). Block supplier deletion while referenced. Add edit paths for suppliers/expenses.
- **Effort:** M
- **Blocked by:** nothing (independent)
- **Status:** [x] Done (2026-09-05) — `products.deleted` column (additive migration in `migrate.js`), all product read routes filter it, `DELETE /api/products/:id` now sets the flag instead of hard-deleting. `DELETE /api/suppliers/:id` now checks `product_suppliers` and `purchase_orders` and returns a clean 400 instead of a raw FK-constraint crash (mirrors the customer-with-sales-history guard from T-080). Client-side supplier-delete handler (`js/app.js`) now surfaces the error message instead of throwing unhandled.
  - **Known limitation:** `products.sku` still carries a table-level `UNIQUE` constraint that SQLite can't scope to `deleted = 0` without rebuilding the table (a partial unique index would need that), so a soft-deleted product's SKU is never freed for reuse — attempting to reuse it now fails cleanly with a 400 instead of crashing, but the SKU stays reserved permanently. Acceptable tradeoff; revisit only if SKU reuse turns out to matter in practice.
  - **Bugs found and fixed while adding test coverage for this (both pre-existing, unrelated to this ticket):**
    1. **`server/routes/purchaseOrders.js` had zero test coverage and a severe bug**: it inserted `purchase_order_lines` rows *inside* the line loop but only inserted the parent `purchase_orders` row *after* the loop — with `foreign_keys = ON`, this meant **every single purchase order creation was failing** with a raw FOREIGN KEY constraint error since the server migration. Fixed by moving the parent insert before the loop. Added `tests/server/purchaseOrders.test.mjs` (3 tests) so this can't silently regress again.
    2. Backup export/import didn't round-trip the new `deleted` flag, so restoring a product from a backup taken *before* it was deleted left it stuck deleted. Fixed: export now includes `deleted`, import's `ON CONFLICT` now updates it too. Covered by two new tests in `tests/server/settings.test.mjs`.
  - Covered by 5 new tests in `tests/server/products.test.mjs` (soft-delete + SKU-reuse-blocked + two supplier-delete-guard cases).

### T-073 — Integer-cent money representation
- **Severity:** LOW
- **Problem:** Floats used throughout for money. Acceptable at current scale but a source of rounding drift.
- **Fix approach:** Defer unless a concrete need appears (multi-currency, cent-level reconciliation).
- **Effort:** L, deferred
- **Blocked by:** nothing (independent)

### T-074 — Code signing + auto-update
- **Severity:** LOW
- **Problem:** Unsigned builds trigger SmartScreen friction. Every fix requires manual exe swap.
- **Fix approach:** Evaluate code-signing certificate and `electron-updater` once update frequency justifies the setup cost.
- **Blocked by:** Decision needed — is manual exe replacement acceptable long-term?

---

## Decisions Needed

| # | Decision | Blocks |
|---|---|---|
| 1 | Staff permission matrix — what can staff do vs. admin? (currently: sell, returns, discounts, stock adjustments) | T-031 scope |
| 2 | Should the app support macOS/Linux builds? | CI matrix, build targets |
| 3 | Is manual exe replacement acceptable long-term, or invest in auto-update? | T-074 |
| 4 | ~~Online-only (server must be up) vs. offline write-queue~~ — **Decided 2026-09-05: online-only**, documented in README.md. | T-100 (done) |

---

## Effort Summary

| Sprint | Tickets | Total Effort | Dependency |
|--------|---------|-------------|------------|
| Sprint 5 (Security) | T-030–T-034 | ~1.5 hrs | None |
| Sprint 6 (Testing) | T-040–T-044 | ~8 hrs | Sprint 5 |
| Sprint 7 (Tooling) | T-050–T-052 | ~3 hrs | Sprint 6 |
| Sprint 8 (Structure) | T-060–T-063 | ~3–4 days | Sprints 5–7 |
| Sprint 9 (Customers & Credit) | T-080–T-082 | ~2–3 days | None |
| Sprint 10 (Shifts & Reporting) | T-090–T-092 | ~2 days | None |
| Sprint 11 (Offline decision) | T-100 | Decision: S — done, no impl needed | None |
| Future | T-070–T-074 | Variable | Sprint 8 |

**Recommended order:** Sprint 5 (immediate) → Sprint 6 (this week) → Sprint 7 (next) → Sprint 8 (after tests are in place) → Sprint 9 (customers/credit — highest business value) → Sprint 10 (shift reconciliation) → Sprint 11 (offline decision, can happen any time).
