# Vast POS — Implementation Backlog

**Source documents:** `PROJECT_OVERVIEW.md`, `CODEBASE_AUDIT_REPORT.md` (2026-08-21)
**Purpose:** Turn the audit's findings into sequenced, actionable tickets.

**A note on scope and confidence:** Finding IDs (C1–C4, H1–H9, M1–M13, L1–L14), file paths, and line numbers below are carried over directly from the audit report — I have not independently re-verified them against the source code. Effort estimates (S/M/L) and the specific fix approach for each ticket are my own judgment, not sourced from either document, and should be treated as a starting point to revise once someone opens the actual files. Where the audit flagged an open question rather than a fact, I've kept it as an explicit "decision needed" rather than assuming an answer.

---

## How to read this backlog

Each ticket has:
- **ID** — carried from the audit where one exists, else a new `T-` ticket number
- **Severity** — Critical / High / Medium / Low, per the audit's own classification
- **Location** — file(s)/line(s) cited in the audit
- **Problem** — what's wrong, in one or two sentences
- **Fix approach** — a concrete implementation direction (my proposal, not verified against the code)
- **Acceptance criteria** — how you'd know it's actually fixed
- **Effort** — S (hours), M (a day or two), L (multi-day) — rough, unverified
- **Blocked by / Decision needed** — anything that has to be settled first

Tickets are grouped into sprints matching the audit's own roadmap (§21), because the sequencing there is sound: safety net → data integrity → security → feature truth → quality.

---

## Sprint 0 — Safety Net (target: 1–2 days)

Nothing in this sprint touches business logic. Goal is to make every later sprint lower-risk.

### T-001 — Initialize version control
- **Severity:** Critical (C2)
- **Location:** repo root (confirmed not a git repo)
- **Problem:** The only copy of the source has no history. One bad edit or disk failure ends the project.
- **Fix approach:** `git init`; commit `.gitignore`-respecting snapshot; push to a private remote (GitHub private repo or equivalent). Tag the current state as `v1.0.0-pre-audit` before any fixes land, so there's a known-good rollback point.
- **Acceptance criteria:** `git log` shows a first commit; remote push succeeds; a second person (or a second machine) can clone and run `npm start`.
- **Effort:** S
- **Blocked by:** nothing — do this first, today.

### T-002 — Remove live data from the repo/build tree
- **Severity:** Critical-adjacent (tied to C2)
- **Location:** `dist/VastPOS-Data/`
- **Problem:** Real shop data (IndexedDB export, caches) sits inside the build output folder. If `dist/` is ever zipped and shared "as a clean build," shop data goes with it.
- **Fix approach:** Delete `dist/VastPOS-Data/` from disk; confirm `.gitignore` excludes `dist/` entirely (not just specific files inside it); document in README that `dist/` should never be committed or distributed as-is.
- **Acceptance criteria:** `git status` after a `npm run dist` shows no tracked changes under `dist/`.
- **Effort:** S
- **Blocked by:** T-001 (so the removal is itself tracked)

### T-003 — Global error visibility
- **Severity:** Medium (M6, partial)
- **Location:** new — no existing handler
- **Problem:** Many async handlers lack try/catch; failures can be silent (e.g., a mid-sale Dexie failure after invoice allocation currently produces no toast).
- **Fix approach:** Add a single `window.addEventListener('unhandledrejection', handler)` and `window.addEventListener('error', handler)` in `app.js` boot sequence. Handler shows a toast and appends a line (timestamp, message, stack if available) to a local rotating log file via a new IPC channel (`append-error-log`) in `main.cjs`.
- **Acceptance criteria:** Manually throwing an unhandled rejection anywhere in the renderer produces a visible toast and a corresponding line in the log file.
- **Effort:** M
- **Blocked by:** T-001

---

## Sprint 1 — Data Integrity (target: 1 week)

The four Critical issues live here, plus the two silent-coercion Highs that are cheap to fix alongside them.

### C1 — Credential hashes leak via backup; import can replace all users
- **Severity:** Critical
- **Location:** `db.js:154–169` (export), `db.js:205–215` (import), `auth.js:277` (`stripAuthFromSettings()`, defined but never called)
- **Problem:** Every backup export includes `authUsers` (salts + PBKDF2 hashes). Every import merges settings verbatim, so a crafted backup file can silently install an attacker-controlled admin account, bypassing the last-admin-removal guard.
- **Fix approach:** Call `stripAuthFromSettings()` inside `exportJson()` before serializing. In `importJson()`, explicitly drop `authUsers` and the legacy `authUsername/authSalt/authHash/authIterations` keys from imported settings rather than merging them. Consider (longer-term, see T-010) moving users into their own Dexie table excluded from export by construction, so this class of bug can't recur.
- **Acceptance criteria:** Exporting a backup and inspecting the JSON shows no `authUsers` or legacy auth keys. Importing a hand-crafted backup containing a fake `authUsers` entry does not change who can log in.
- **Effort:** S
- **Blocked by:** nothing

### C3 — Invoice numbering race condition
- **Severity:** Critical
- **Location:** `db.js:130–135` (`nextInvoiceNumber()`), called from `app.js:823` (checkout) and `app.js:1510` (return), outside the write transaction
- **Problem:** get→increment→put is not atomic and happens before/outside the sale transaction. Overlapping operations (e.g., a checkout completing while a return confirms) can interleave and produce duplicate invoice numbers; a failed transaction after allocation burns a number, creating gaps.
- **Fix approach:** Move the read-increment-write of `lastInvoiceNumber` inside the same Dexie `rw` transaction that writes the sale/return record. Dexie serializes operations within a transaction scope, so this closes the race. If the transaction aborts, the counter increment aborts with it (no burned numbers).
- **Acceptance criteria:** Two checkout flows triggered in rapid succession (test harness or manual double-click race) never produce the same invoice number. A forced transaction failure (e.g., simulated Dexie error) leaves the counter unchanged.
- **Effort:** M
- **Blocked by:** **Decision needed** — must invoice numbering be strictly gap-free for the local tax authority, and does it reset yearly? This affects whether "abort leaves no gap" is sufficient or whether you also need a reconciliation/audit view for any historical gaps already in the data.

### C4 — Oversell / negative stock window
- **Severity:** Critical
- **Location:** pre-check at `app.js:807–813`; blind decrement inside transaction at `app.js:849–851`
- **Problem:** Stock is checked once, then (after several `await` points for totals/rules/invoice allocation) decremented inside a transaction without re-checking. A second concurrent checkout, adjustment, or import between the check and the decrement can drive quantity negative.
- **Fix approach:** Inside the transaction, immediately before `products.update(...)`, re-read the product and assert `(p.quantity ?? 0) >= line.qty` for every line; if not, `throw` to abort the transaction atomically, and surface a "stock changed, please retry" toast to the cashier.
- **Acceptance criteria:** Simulating two near-simultaneous checkouts for the last unit of a product results in exactly one success and one friendly-rejected retry, never negative stock.
- **Effort:** M
- **Blocked by:** nothing (independent of C3, can be done in parallel)

### H8 — Tax rate >1 silently coerced to 0
- **Severity:** High
- **Location:** `app.js:1925–1926`
- **Problem:** An out-of-range tax rate is silently saved as 0 while the UI shows a success toast, so a shop owner could unknowingly zero out tax on every sale.
- **Fix approach:** Validate `0 <= taxRate <= 1` at the settings-form submit handler; reject with a visible error (not a silent coercion) if out of range.
- **Acceptance criteria:** Entering "1.5" (or any value outside 0–1) in the tax field produces a rejection message and the previous valid rate is retained.
- **Effort:** S
- **Blocked by:** nothing

### H9 — Negative sell price accepted
- **Severity:** High
- **Location:** `app.js:1841, 1849`
- **Problem:** Product form validates only that the price is finite, not that it's non-negative, allowing a negative `unitPrice` to produce negative revenue lines.
- **Fix approach:** Extend the existing numeric validation to also reject `< 0` for `unitPrice` and `costPrice`.
- **Acceptance criteria:** Attempting to save a product with a negative price is rejected at the form level.
- **Effort:** S
- **Blocked by:** nothing

---

## Sprint 2 — Security (target: 1 week)

### H2 — Default credentials + weak password policy
- **Severity:** High
- **Location:** first-run auto-create at `app.js:195–200`; credentials printed on-screen at `index.html:151`; minimum length 4 at `auth.js:43`
- **Problem:** First run silently provisions `admin/admin` and prints those exact credentials on the login screen. Minimum password length is 4.
- **Fix approach:** On first login of the default account, force a password-change flow before allowing entry to the app. Raise minimum length to 8. Until changed, show a persistent "default account active" warning banner in Settings.
- **Acceptance criteria:** A fresh install cannot reach the main app with `admin/admin` still active — the change-password screen is unavoidable on first login. A password under 8 characters is rejected at creation/change time.
- **Effort:** M
- **Blocked by:** nothing

### H7 — CSP effectiveness unverified for file:// loads
- **Severity:** High
- **Location:** header injection at `main.cjs:36–45`; no `<meta>` fallback in `index.html`
- **Problem:** CSP is applied via `webRequest.onHeadersReceived`, which may not reliably apply for `loadFile()` (`file://`) across Chromium/Electron versions. If it doesn't apply, the renderer runs with no CSP at all, compounding H1.
- **Fix approach:** Add a `<meta http-equiv="Content-Security-Policy" content="...">` tag to `index.html` matching the header policy, as defense-in-depth regardless of whether the header path works. Then open DevTools → Network/Security panel on a running build and confirm which mechanism is actually active.
- **Acceptance criteria:** DevTools confirms a CSP is applied (from either source) on a `file://`-loaded window; the meta tag is present as a documented fallback either way.
- **Effort:** S
- **Blocked by:** nothing

### H1 — Stored XSS via unvalidated imported settings (logo) and unvalidated import record types
- **Severity:** High
- **Location:** logo preview `innerHTML` at `app.js:543`; receipt `<img src="${logo}">` at `app.js:882`; unvalidated bulk-put of `adjustments`, `purchaseOrders`, `discountRules` at `db.js:200–202`
- **Problem:** Product images are guarded by `safeProductImageSrc()`; the logo is not. A malicious or hand-edited backup can inject persistent HTML via the logo field. Three other record types are imported with no validation at all.
- **Fix approach:** Apply the existing `safeProductImageSrc()` guard (or an equivalent `data:image/` check) to the logo field wherever it's interpolated. Add validators for `adjustments`, `purchaseOrders`, and `discountRules` on import, matching the pattern already used for products/sales/suppliers/expenses.
- **Acceptance criteria:** A backup file with a logo field containing `<script>` or an `onerror` payload does not execute on import or on receipt render. Import of a malformed `adjustments`/`purchaseOrders`/`discountRules` record is rejected or sanitized, not raw-inserted.
- **Effort:** M
- **Blocked by:** nothing

### H3 — Role model enforces nothing operationally
- **Severity:** High
- **Location:** `renderAuthUsersSection`, `app.js:1547–1551` — the only place role is checked
- **Problem:** Staff can delete products/suppliers/expenses, edit settings (including tax/currency), process returns, and import backups (which, combined with C1, is a privilege-escalation path) — the admin/staff distinction gates exactly one UI section and nothing else.
- **Fix approach:** Once the permission matrix is decided (see decision below), enforce checks inside the operation functions themselves — the same pattern `addUser` already uses — not in render/visibility logic.
- **Acceptance criteria:** A staff-role session attempting a disallowed operation (per the agreed matrix) is rejected at the function level even if the UI element is somehow reachable (e.g., via console).
- **Effort:** L (depends on how many operations the matrix covers)
- **Blocked by:** **Decision needed** — which operations may staff perform? Returns? Discounts above some threshold? Backup imports? Price edits? This has to be settled before H3 can be implemented correctly rather than guessed at.

---

## Sprint 3 — Feature Truth (target: 1 week)

### T-010 — Wire or remove dead UI elements
- **Severity:** High (H5, H6, M10 combined)
- **Location:** sidebar Lock button (`#btn-logout`, `index.html:217–220`, zero listeners); CSV import button (`#import-csv-file`, `index.html:372–375`); CSV export button (`#btn-export-csv`, `index.html:824–826`); reorder-by-supplier card (`#reorder-body`, `index.html:620–636`, no render function); `"voided"` status filters (`app.js:69–70,1182`) referencing a status nothing ever sets
- **Problem:** Multiple UI elements are present and look functional but do nothing — including a Lock button, which is arguably the primary purpose of having separate staff accounts.
- **Fix approach:** For each item, either implement it or remove it from the UI — no third state. Minimum recommendation: wire the Lock button (cheapest, highest cashier-facing value — it likely just needs to call the same logic as the existing "Lock app now" Settings action). CSV import/export and the reorder report can be removed from the UI now and re-scoped as future features (see the companion features document) rather than left as broken promises.
- **Acceptance criteria:** No button or card in the shipped UI is inert. `BACKLOG.md`/docs reflect only what's actually implemented.
- **Effort:** M
- **Blocked by:** nothing for the Lock button; **decision needed** on whether CSV tooling and the reorder report are removed now or built (see Future Features doc)

### H4 / M13 — Returns ledger and refund-tax correctness
- **Severity:** High / Medium
- **Location:** `isReturnableSale` at `app.js:1384–1386`; return processing at `app.js:1503–1535`; refund tax computed at `app.js:1506`
- **Problem:** A completed sale stays returnable indefinitely with no per-line returned-quantity tracking, so the same sale can be returned repeatedly — each time restocking and refunding again. Separately, refunds are computed using the *current* tax rate rather than the rate at time of sale, so a historical refund is wrong after any rate change.
- **Fix approach:** Add per-line `returnedQty` tracking (either a new field on the sale line or a derived aggregate over linked return records) and block a return once the full original quantity has already been returned. Store and use `sale.tax` (the rate at time of the original sale, already captured) for refund calculation instead of re-reading current settings.
- **Acceptance criteria:** Attempting to return more units than were originally sold on a given line is rejected. A refund issued after a tax-rate change still reflects the original sale's rate.
- **Effort:** M
- **Blocked by:** nothing

### M3 — Restore semantics (merge vs. replace)
- **Severity:** Medium
- **Location:** `importJson`, `db.js:177–216`
- **Problem:** Import always merges (bulk-puts, never deletes), so "restore a backup after corruption" resurrects bad records rather than replacing them; a rewound `lastInvoiceNumber` on import can also cause number reuse.
- **Fix approach:** Add an explicit "Replace all data" import mode alongside the existing merge behavior, gated behind a confirmation dialog that states clearly what will be deleted. Guard against the invoice counter being rewound below its current value on import (take the max of current and imported).
- **Acceptance criteria:** User can choose merge or full-replace on import, with a confirmation step for replace. Importing an older backup never decreases the invoice counter.
- **Effort:** M
- **Blocked by:** **Decision needed** — should import default to merge, replace, or always prompt? (Audit lists this as an open question, §23.)

### M4 — Demo data seeded into production catalogs
- **Severity:** Medium
- **Location:** `initDefaults`, `db.js:114–125`
- **Problem:** Sample products (e.g. `FIL-OIL-01`) are seeded automatically into any empty catalog, including a real shop's first-ever run.
- **Fix approach:** Move seeding behind an explicit "Load demo data" button in Settings; first-run on an empty catalog should start genuinely empty.
- **Acceptance criteria:** A fresh install with no interaction has zero products until either real ones are added or demo data is explicitly requested.
- **Effort:** S
- **Blocked by:** **Decision needed** — keep demo seeds for trials at all, or drop entirely? (Audit §23.)

### T-011 — Documentation truth pass
- **Severity:** High (part of H5)
- **Location:** `BACKLOG.md`, `REPORT.md`
- **Problem:** BACKLOG marks several unimplemented items `[x]` done (P2-4, P2-5, P2-12, P2-13, P2-14, TD-1); REPORT.md asserts `sandbox:true` (it's actually `false`) and predates the IndexedDB migration.
- **Fix approach:** Rewrite BACKLOG.md to reflect actual implementation status (this backlog doc can supersede it going forward). Either update or retire REPORT.md. Add a real README with setup/run instructions (currently absent — L12).
- **Acceptance criteria:** No doc in the repo claims a feature is done that isn't. README allows a new machine to get `npm start` running from a clean clone.
- **Effort:** S
- **Blocked by:** T-010 (so doc status reflects post-fix reality, not mid-fix)

---

## Sprint 4 — Quality (target: 1 week+, ongoing)

### T-020 — Test suite for money-critical logic
- **Severity:** Medium (M6)
- **Location:** new
- **Problem:** Zero tests exist. Discount stacking/clamping, weighted-average PO costing, invoice sequencing, and import validation are exactly the kind of pure-ish logic that's cheap to lock down and expensive to get wrong silently.
- **Fix approach:** Introduce Vitest. Prioritize test coverage in this order: `applyDiscountRules` / `cartTotalsWithRules`, `nextInvoiceNumber` (post-C3 fix), PO weighted-average cost calculation, `processReturn` (post-H4 fix), `importJson` rejection cases (post-H1/C1 fixes). Wire `npm test` into `package.json`.
- **Acceptance criteria:** `npm test` runs and passes; the five functions above have at least happy-path + one edge-case test each.
- **Effort:** L
- **Blocked by:** Sprints 1–3 (testing fixed behavior is more useful than testing behavior about to change)

### T-021 — Lint and static checks
- **Severity:** Medium (M6)
- **Location:** new
- **Problem:** No ESLint/typecheck; typos fail only at runtime.
- **Fix approach:** Add ESLint with a sensible base config; fix resulting warnings incrementally rather than all at once.
- **Acceptance criteria:** `npm run lint` exists and passes (or has a tracked, justified exception list).
- **Effort:** M
- **Blocked by:** nothing, but lower priority than T-020

### M1 — Date/timezone inconsistency
- **Severity:** Medium
- **Location:** `db.js:234–237` (local date) vs. `app.js:2123` (UTC `toISOString()` in report presets)
- **Problem:** Sales are keyed by local calendar date, but report date-range presets compute using UTC, causing off-by-one range errors near midnight in UTC+ timezones (Uganda is UTC+3, so this is directly relevant).
- **Fix approach:** Introduce a single local-date utility function used everywhere date ranges are computed, replacing the ad-hoc UTC calls in report presets.
- **Acceptance criteria:** A sale made at, e.g., 11:30 PM local time consistently appears in "Today" reports run at any point that same local day.
- **Effort:** S
- **Blocked by:** nothing — this is a real correctness bug for the actual deployment timezone and could arguably be pulled forward into Sprint 1 if reports are used daily.

### M5 — Full-table scans in hot paths
- **Severity:** Medium
- **Location:** `app.js:619,949,1045,1343,1690` (catalog/stock/rule selects); `app.js:2287` (barcode match scans the whole product table per lookup)
- **Problem:** Fine at current scale; barcode lookup in particular does a full-table scan on every scan event.
- **Fix approach:** Add an indexed `where('barcode').equals(...)` query for barcode lookup specifically (highest-frequency operation); consider indexed queries for the others opportunistically.
- **Acceptance criteria:** Barcode scan lookup uses an indexed query, not `toArray().find()`.
- **Effort:** S
- **Blocked by:** nothing

### T-022 — Auto-backup retention
- **Severity:** Low (L14)
- **Location:** `auto-save-backup` IPC handler
- **Problem:** Single daily file, overwritten each run — a corrupted morning backup destroys the previous day's copy with no rotation.
- **Fix approach:** Keep N days of dated backup files (e.g., `vast-pos-backup-YYYY-MM-DD.json` already has a dated name — just stop overwriting and instead prune anything older than N days).
- **Acceptance criteria:** After N+1 days of runs, exactly N backup files exist, oldest pruned.
- **Effort:** S
- **Blocked by:** nothing

### T-023 — Low-priority hygiene sweep
- **Severity:** Low (L1–L11 batch)
- **Location:** various
- **Problem:** Window title "swift Pos" (L1); junk files `query` and `vast/settings.local.json` (L2); `esc()` doesn't escape single quotes (L3); emoji icons inconsistent with the SVG icon system (L5); inline styles in generated markup (L6); no focus trap in modals (L8); capped lists without pagination controls (L9); silent `persistCart` quota-failure swallowing (L10).
- **Fix approach:** Batch these as a single cleanup pass once Sprints 1–3 land — none are individually urgent, but they accumulate as friction for future maintainers.
- **Acceptance criteria:** Each item resolved or explicitly deferred with a reason noted in a tracked issue.
- **Effort:** M (as a batch)
- **Blocked by:** nothing functionally, but low value to do before the sprints that touch the same files

---

## Long-Term / Architectural (not sprint-scheduled)

### T-030 — Extract an `operations.js` service layer
- **Severity:** structural (addresses root cause noted in the audit's Architecture Assessment)
- **Problem:** Business invariants (stock ≥ 0, unique invoice per sale, one-return-per-line) currently live inside render/event handlers in the 2,340-line `app.js` monolith rather than a dedicated layer, which is the root cause that makes C3/C4/H4 possible in the first place and makes them possible to reintroduce later.
- **Fix approach:** Extract sale/return/PO/adjustment logic into pure(r) functions in a new `operations.js` that take inputs and return results, independent of DOM/rendering. This is what makes T-020's test suite tractable long-term and prevents future panels from bypassing the rules Sprint 1 just added.
- **Effort:** L — this is genuinely a multi-week undertaking, not a sprint item. Recommend doing it *after* Sprints 0–4, once the correct behavior is locked down by tests, so the extraction is a refactor (behavior-preserving) rather than a redesign.

### T-031 — Integer-cent money representation
- **Problem:** Floats used throughout for money; acceptable at current scale per the audit but a source of rounding drift if precision or multi-currency needs grow.
- **Fix approach:** Defer unless/until a concrete need appears (multi-currency, cent-level reconciliation requirements). Not worth the churn preemptively.
- **Effort:** L, deferred

### T-032 — Code signing + auto-update path
- **Problem:** Unsigned builds trigger SmartScreen friction; every fix currently requires a manual exe swap at the shop.
- **Fix approach:** Evaluate a code-signing certificate and `electron-updater` once the app is stable enough that update frequency justifies the setup cost.
- **Blocked by:** **Decision needed** — is manual exe replacement acceptable long-term, or is update infrastructure worth investing in now? (Audit §23, Q9.)

---

## Decisions Needed Before Certain Tickets Can Proceed

Consolidated from the tickets above — these are yours to make, not something more code review resolves:

| # | Decision | Blocks |
|---|---|---|
| 1 | Staff permission matrix — what can staff do vs. admin? | H3 |
| 2 | Restore semantics — merge, replace, or both? | M3 |
| 3 | Invoice numbering — must it be strictly gap-free? Reset yearly? | C3 (implementation detail) |
| 4 | Discount stacking policy — can multiple auto-rules stack, and is there a combined cap? | M11 (not detailed above, but relevant to T-020 test design) |
| 5 | Demo/seed data — keep for trials, or remove entirely from production builds? | M4 |
| 6 | Hardware targets — which receipt printer / barcode scanner models to certify against? | affects future ESC/POS feature, not current backlog |
| 7 | Auto-update appetite — manual exe swaps OK long-term, or invest in signed auto-update? | T-032 |

---

## Suggested Sequencing Summary

```
Sprint 0 (1-2 days)  → git, remove live data, error logging
Sprint 1 (1 week)    → C1, C3, C4, H8, H9   [the four Criticals + cheap Highs]
Sprint 2 (1 week)    → H2, H7, H1, H3        [security]
Sprint 3 (1 week)    → H4/M13, M3, M4, dead-UI wiring, doc truth pass
Sprint 4 (1 week+)   → tests, lint, M1, M5, backup retention, hygiene sweep
Later                → operations.js extraction, integer-cent money, signing/updates
```

Do not deploy to the real shop before Sprint 2 completes — that's the point at which the credential-leak and stock-integrity risks are actually closed, per the audit's own recommendation.


---

## Sprint Completion Log (Aug 2026)

All four sprints executed. Summary of outcomes and explicit deferrals:

- **Sprint 0** — git repo initialized (tag `v1.0.0-pre-audit`), live data relocated out of
  the build tree, rotating error log via IPC. *Note:* no git remote configured yet.
- **Sprint 1** — C1 (auth secrets stripped from backups), C3 (atomic gap-free invoice
  allocator), C4 (atomic sale transaction with stock re-check), H8/H9 validation,
  `js/logic.js` extracted, M4 seeding removed from startup.
- **Sprint 2** — H2 (forced password change, min length 8, no default-credential hints),
  H1 (logo/image URL guards + CSP meta fallback), H3 (role-based UI split; staff limited
  to POS/returns/discounts/stock adjustments).
- **Sprint 3** — T-010 dead UI wired for real (logout, CSV import/export, reorder report,
  sale detail modal + void sale with restock), H4/M13 per-line returns ledger with
  partial returns at original tax rate, M3 import merge/replace prompt with counter
  rewind guard surfaced in UI, M4 demo-data button.
- **Sprint 4** — T-020 Vitest suites (`tests/logic.test.mjs`, `tests/db.test.mjs`;
  caught and fixed a real `importJson` structure gap — arrays were accepted),
  T-021 ESLint flat config (`npm run lint`, clean), M1 local-date presets,
  M5 indexed barcode lookup, T-022 7-day rolling auto-backup retention,
  T-023 hygiene sweep.

T-023 item dispositions: L1 done · L2 done · L3 done (app.js + charts.js) ·
L5 done (cash/card/phone/tag SVG symbols) · L6 done (inline styles replaced with
CSS utility classes: `.m-0`, `.cat-row`, `.adj-pos`/`.adj-neg`, `.span2`, `.po-main`,
`.sale-total`, `.detail-ok`, etc.) · L8 done (focus trap + Escape on all modals) ·
L9 done (generic `paginate()` in logic.js; pagination controls on adjustment history,
PO history, and recent returns lists) · L10 done.

**T-001 partial:** git init + tag done; no remote configured (deferred — single-machine
deployment, push can be added later).

**Long-term deferred (no action needed now):**
- T-031 integer-cent money — backlog itself says "defer unless concrete need appears"
  (no multi-currency precision requirement yet).
- T-032 code signing + auto-update — user confirmed manual exe swaps are acceptable
  for the single-PC shop deployment.
- T-030 operations.js extraction — architectural refactoring, recommend doing after
  all feature work stabilizes.
