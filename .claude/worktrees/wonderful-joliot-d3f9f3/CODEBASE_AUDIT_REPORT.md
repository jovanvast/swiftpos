# Vast POS — Codebase Audit & Remediation Report

**Date:** 2026-08-21
**Scope:** Full inspection of `C:\Users\user\Desktop\POs` — Electron main process, preload bridge, renderer (app/db/auth/charts), markup, styles, packaging config, build artifacts, and docs.
**Method:** Every source file read in full; all BACKLOG/REPORT claims cross-checked against actual code; workflows traced end-to-end; dead-code and security hypotheses verified by exhaustive search.
**Companion doc:** [`PROJECT_OVERVIEW.md`](./PROJECT_OVERVIEW.md) (factual system description).

---

## 1. Executive Summary

Vast POS is a well-scoped offline POS for a single spare-parts shop. The code is readable, consistently escaped, uses IndexedDB sensibly, has real transaction usage where it matters most often, and ships a genuinely useful feature set (checkout, returns, stock-in with weighted-average costing, adjustments audit trail, discount rules, reports, backups).

However, the application is **not yet production-safe**. The audit found:

- **4 Critical issues** — credential material leaking into every backup *and* replaceable via import (silent account takeover); invoice numbers allocated non-atomically outside the sale transaction; stock decrements without in-transaction guards (oversell/negative stock); **no version control on the only copy of the source**.
- **10 High issues** — stored-XSS vector through unvalidated backup-imported settings; advertised default credentials `admin/admin`; a role system that enforces nothing; returns that can be replayed infinitely (inventory/refund fraud); stale cart pricing that can save sales whose totals contradict their own line items; a documentation set that confidently marks absent features as done (CSV import/export, void sales, sale detail view, reorder report — none exist); a dead sidebar Lock button; CSP whose effectiveness for `file://` loads is unverified; silent money-affecting input coercions (tax rate, negative prices).
- ~23 Medium and ~16 Low issues covering date/timezone inconsistencies, destructive UX (Esc wipes cart), stale UI state after returns/mutations (status bar, stock ceilings), merge-only restore semantics, orphaning deletes (suppliers, categories), demo seed data in production first-run, missing retail essentials with no workaround path (cash tendering/change due, receipt reprint, held sales), performance ceilings, zero tests/lint/CI/telemetry, unsigned builds with no update path, and assorted hygiene items.

The good news: none of the Critical/High items require an architectural rewrite. They are concentrated, concrete fixes in `db.js`, `auth.js`, `main.cjs`, and specific handlers in `app.js`. A focused remediation week makes this deployable.

---

## 2. Project Overview

(Condensed — full detail in PROJECT_OVERVIEW.md)

Offline single-PC Electron 43 + vanilla JS + Dexie/IndexedDB POS for spare-parts retail. Nine panels (Checkout, Returns, Products, Stock In, Stock Alerts, Expenses, Reports, Suppliers, Settings), local multi-user auth (admin/staff), JSON backup/restore plus daily auto-backup to a folder, receipt printing via `webContents.print`, portable-exe data portability. No network anywhere.

---

## 3. Architecture Assessment

**Strengths**
- Correct Electron security baseline: `contextIsolation:true`, `nodeIntegration:false`, IPC-only FS access gated by dialog-approved paths (`main.cjs:17,54–75`).
- Clean layering for its size: storage (`db.js`) / auth (`auth.js`) / presentation+logic (`app.js`) / charts (`charts.js`).
- Sensible use of Dexie transactions for multi-write operations (sale, return, PO, adjustment).
- Indexed queries where it counts (`createdAtDate`, `invoiceNumber`, `status`, `originalSaleId`) after v3/v4 migrations.
- Zero-dependency SVG charts; no network surface at all (`connect-src 'none'`).

**Weaknesses**
- `app.js` is a 2,340-line monolith mixing rendering, business rules, and orchestration; business invariants (stock ≥ 0, unique invoice per sale, one-return-per-line) live inside render/event handlers rather than a service layer — the root cause of C3/C4/H4 below.
- Business integrity depends on renderer discipline: any future panel or script change can bypass stock/invoice rules because there is no enforced write path.
- State duplication across three storages (IndexedDB truth, localStorage cart/theme/markers, sessionStorage auth) with independent failure modes and no reconciliation story.
- Documentation is treated as authoritative but has drifted badly from code (H5), which will mislead every future maintainer.

---

## 4. Technology Stack Assessment

| Choice | Verdict | Notes |
|---|---|---|
| Electron 43 | ✅ reasonable | Very current; pin exact version in CI later. `sandbox:false` is unnecessary for this preload (contextBridge+ipcRenderer are available in sandboxed preloads) |
| Vanilla JS / no bundler | ✅ appropriate at this scale | Matches REPORT.md's own architecture verdict |
| Dexie 4 over IndexedDB | ✅ right tool | Direct relative import from `node_modules` (`db.js:2`) is unusual but explicitly packaged (`build.files`) — works today, fragile under tooling changes |
| PBKDF2-SHA256 120k | ⚠️ acceptable locally | Fine vs. casual attackers; weak vs. offline GPU attack on a stolen `VastPOS-Data` folder; min password length 4 is far too low (H2) |
| Floats for money | ⚠️ acceptable small-scale | Rounding drift possible; integer cents would be safer if multi-currency/precision needs grow |
| electron-builder portable+NSIS | ✅ fits use-case | Unsigned binaries → SmartScreen friction; no auto-update path (M7) |

---

## 5. Codebase Structure

See PROJECT_OVERVIEW.md §2 for the full tree. Notable structural facts:

- All logic in 4 JS modules; largest (`app.js`) holds everything UI.
- `index.html` contains the complete static SPA including login gate, all panels, modals, and an inline SVG sprite — panels are shown/hidden, never re-fetched.
- Junk/non-source files in repo root: `query` (contains the word "mysql"), `vast/settings.local.json` (AI-tool permissions), stale `REPORT.md`.
- `dist/` contains built exes **and a live user-data folder** (`dist/VastPOS-Data/IndexedDB/...`) — real app data sitting next to build artifacts.

---

## 6. Functional Analysis

Working features are inventoried in PROJECT_OVERVIEW.md §8. The functionally significant gaps:

| Gap | Evidence | Impact |
|---|---|---|
| CSV import/export buttons do nothing | `index.html:372–375,824–826`; zero CSV code in `js/` | Users will attempt migration/bulk load and silently fail; BACKLOG marks both [x] done |
| Reorder-by-supplier report permanently empty | `index.html:620–636` (`#reorder-body`), no render fn | Dead card presented as a feature |
| Void sale / sale detail absent despite "[x]" | Only `status!=="voided"` filters exist (`app.js:69–70,1182`); nothing sets that status; recent-sales action cells empty (`app.js:1308`) | No way to reverse a mistaken sale except full return flow; reporting filter is dead code |
| Sidebar Lock button dead | `#btn-logout` (`index.html:217–220`) never wired; only Settings→"Lock app now" works (`app.js:303–306`) | Cashiers can't fast-lock the till — the primary purpose of staff accounts |
| Returns are infinitely repeatable | `isReturnableSale` (`app.js:1384–1386`) only excludes voided/prior-return-of-original; original stays `completed`; no per-line returned-qty tracking | Restock + refund each time → inventory inflation, refund fraud (H4) |
| Restore = merge, not restore | `importJson` bulkPuts over current DB; nothing deleted (`db.js:177–216`) | "Restore backup after corruption" resurrects bad records; rewound `lastInvoiceNumber` reissues numbers (M3) |
| Demo products seeded into empty shops | `initDefaults` (`db.js:114–125`) | First real sale environment polluted with FIL-OIL-01 etc.; easy to miss when deleting (M4) |

---

## 7. Security Audit

### C1 — Backups leak credential hashes; crafted backup replaces all users (CRITICAL)
- `exportJson()` dumps **every settings row**, including `authUsers` with salt+PBKDF2 hash (`db.js:154–169`). `stripAuthFromSettings()` exists precisely for this (`auth.js:277–283`) but is **never imported or called**.
- `importJson()` merges settings verbatim (`db.js:205–215`): importing any backup file overwrites `authUsers` wholesale → attacker-crafted user with a known password hash becomes admin; also bypasses `removeUser`'s last-admin guard.
- Combined with auto-backup writing to an arbitrary user-chosen (possibly shared/network) folder, hashed credentials propagate wherever backups go.
- **Fix:** strip auth keys on export; reject/skip `authUsers` (+ legacy auth keys) on import; consider storing users in their own table excluded from export entirely.

### H1 — Stored XSS via imported settings (HIGH)
- `settings.logo` is interpolated raw into HTML in three places: logo preview `innerHTML` (`app.js:543`), receipt `<img src="${logo}">` (`app.js:882`). Product images are guarded by `safeProductImageSrc()`, but **logo is not**. Because `importJson` performs no validation on settings values, a malicious/hand-edited backup yields persistent HTML injection in a privileged renderer.
- Also unvalidated on import: `adjustments`, `purchaseOrders`, `discountRules` are bulkPut raw (`db.js:200–202`).
- **Fix:** apply the same `data:image/` guard to logo; validate remaining record types; whitelist/coerce settings keys.

### H2 — Default credentials + weak policy (HIGH)
- First run silently creates `admin/admin` (`app.js:195–200`) and the login screen prints those credentials (`index.html:151`); minimum password length 4 (`auth.js:43`); no lockout/rate limit on login (offline brute force of a stolen data folder is the bigger risk anyway).
- **Fix:** force password change on first login of default account; raise minimum (8+); show "default account active — change it" warning until changed.

### H3 — Role model is cosmetic (HIGH)
- Staff/admin distinction gates exactly one UI section (`renderAuthUsersSection`, `app.js:1547–1551`). Staff can delete products, delete suppliers/expenses, edit settings incl. tax/currency, process returns, import backups (→ privilege escalation via C1), adjust stock without traceable approval.
- **Fix:** decide the permission matrix; enforce checks in the operation functions (like `addUser` already does), not in visibility.

### H7 — CSP effectiveness unverified for file:// (HIGH)
- CSP is injected via `webRequest.onHeadersReceived` (`main.cjs:36–45`). For `loadFile()` (file:// scheme) header interception behavior varies across Chromium/Electron versions; there is no `<meta http-equiv="Content-Security-Policy">` fallback in `index.html`. If headers aren't applied, the renderer runs with **no CSP at all**, compounding H1.
- **Fix:** add meta CSP to index.html regardless (defense in depth), then verify header path with DevTools.

### Other security observations
- Session flags in sessionStorage survive reloads, die with window; no idle auto-lock (recommend optional timer).
- `approvedPaths` mitigates arbitrary FS write/read well; `auto-save-backup` writes renderer-supplied content but only to the configured folder (`main.cjs:105–116`) — acceptable.
- Unused exposed IPC (`read-file`, `show-open-dialog`, `get-app-version`) enlarges attack surface for zero benefit (M9).
- `esc()` doesn't escape single quotes; safe today because attributes always use double quotes — fragile pattern (L3).
- No secrets in code; no network; nothing to intercept.

---

## 8. Database & Data Integrity Audit

### C3 — Invoice numbering race (CRITICAL correctness)
- `nextInvoiceNumber()` = get → +1 → put, **not atomic** (`db.js:130–135`), and it's called **before/outside** the sale transaction (`app.js:823`, `app.js:1510`). Two overlapping flows (e.g., F10 checkout while a return confirms) interleave at await points → duplicate invoice numbers. Additionally, if the subsequent transaction throws, the number is burned (gaps). Sequential tax invoices are the app's explicit design goal (REPORT §3.9).
- **Fix:** allocate inside the same `rw` transaction (Dexie transactions serialize); on failure the transaction aborts without burning the counter.

### C4 — Oversell / negative stock window (CRITICAL)
- `completeSale` pre-checks stock per line (`app.js:807–813`), then awaits totals/rules/invoice (multiple async hops), then opens a transaction that **re-reads but blindly decrements** (`app.js:849–851`) without comparing against line qty again. Any interleaving mutation (second checkout, adjustment, import) between check and tx drives quantity negative; weighted-average costing then misbehaves on negative qty (M12).
- **Fix:** inside the tx: `if ((p.quantity ?? 0) < line.qty) throw` → abort atomically; surface friendly retry toast.

### Schema/constraint gaps
- SKU uniqueness is check-then-add in JS (`app.js:1852–1859`) — fine single-user, but no DB-level guarantee survives imports (a backup can carry duplicate SKUs).
- No referential cleanup anywhere: deleting products/suppliers leaves dangling IDs in sales lines, adjustments, PO lines, discount rules (renderers fall back to raw UUIDs). At minimum document; better: block deletes with usage counts, or soft-delete products.
- `sales.status` values unconstrained; `discountRules.active` mixes semantics if imported data uses booleans (engine queries `.equals(1)`, `app.js:335`) — normalize on import.
- Import validation covers products/sales/suppliers/expenses only (`db.js:142–150`); validators don't check `costPrice`, `barcode`, `image`, negative `unitPrice` is impossible via `isNum≥0` ✔ but form-level gap remains (H9).

### Backup/restore concerns
- Merge-only restore (see M3); no schema-version gate on import (v2 marker exists but unchecked beyond presence); no pre-import warning that current data won't be removed; auto-backup overwrites the single daily file — a corrupted morning run destroys the previous day's copy (recommend rolling N-day retention, trivially done in `auto-save-backup`).

---

## 9. API & Integration Audit

- External APIs/integrations: **none** (fully offline) — nothing to audit beyond IPC.
- IPC contract is small and mostly tight; findings: unused channels (M9), sync `fs.writeFileSync` on the main process for potentially multi-MB backups (UI-wide jank during save; M8), `print-receipt` accepts arbitrary `deviceName`/`silent` from the renderer (harmless locally; note for hardening).
- Preload exposes exactly named functions — good pattern; keep it allowlisted as features grow.

---

## 10. Performance Audit

Measured patterns (fine now, ceiling later):
- Full-table scans: POS list, catalog, stock alerts, product selects for rules/PO (`toArray()` at `app.js:619,949,1045,1690,1343`), barcode match falls back to `(await db.products.toArray()).find(...)` per scan (`app.js:2287`).
- `renderAll()` runs **14 tasks in parallel on every boot/login** including hidden panels (reports, settings, suppliers, expenses) — contradicts BACKLOG TD-1 ("lazy") (`app.js:2302–2322`).
- Reports compute over the whole range in JS after indexed fetch — correct approach; day-zero-fill loop is O(days) — fine.
- Cart renders recompute totals via DOM reads + rule query per keystroke on discount input (`app.js:1800–1802` triggers full `renderCart`) — minor.
- Main-process sync writes block all windows briefly (M8).

Verdict: no user-visible problems at hundreds of products/thousands of sales; add debounce/virtualization and indexed barcode lookup before ~10k products or slow-POS complaints.

---

## 11. Reliability & Failure-Handling Audit

- Unhandled rejection paths: many async handlers lack try/catch (product form, supplier/expense forms, export, PO submit). A mid-sale Dexie failure after invoice allocation burns the number and leaves the cart intact with **no toast** (silent failure).
- Esc clears the entire cart instantly, no confirm (`app.js:2259–2261`) — accidental full-cart loss one key away on the busiest screen (M2).
- Auto-backup failures are captured to localStorage and shown in Settings only — no proactive nudge when the configured folder becomes unwritable (USB removed) (M6-adjacent).
- Power-loss safety is actually decent: cart persisted per render; sales atomic per transaction; worst case loses current cart.
- No global `unhandledrejection`/`error` handlers, no crash log file, no breadcrumbs — support means "reproduce blind" (M6).

---

## 12. Testing & Quality Assessment

- **Tests: none.** No test runner, no assertions, no fixtures. Money math (discounts stacking/clamping, weighted-average cost, refund tax), invoice sequencing, and import validation are exactly the kind of pure-ish logic Vitest would lock down cheaply (BACKLOG P3-4 deferred).
- **Lint/typecheck: none.** No ESLint/TS/JSDoc enforcement; typos fail only at runtime.
- **CI: none** (and cannot exist until version control does — see C2).
- Weak-spot tests needed first: `applyDiscountRules`, `cartTotalsWithRules`, `processReturn`, PO cost averaging, `importJson` rejection cases, `nextInvoiceNumber`.

---

## 13. Deployment & Infrastructure Assessment

- **C2 — No version control.** The folder is not a git repository (confirmed). `.gitignore` exists but governs nothing. One disk failure or bad edit loses the entire product. This is the cheapest, highest-value fix in the report.
- Builds present and apparently functional (portable + NSIS, dexie bundled via `files` whitelist).
- Unsigned binaries → SmartScreen/MOTW friction on customer machines; no auto-updater → every fix requires manual redeployment to the shop PC.
- `dist/` contains a **live data folder** from a portable test run — risk of shipping personal/shop data inside a "clean build" zip, and of the owner mistaking it for a backup.
- Portable mode is a genuinely good fit (data beside exe) but nothing warns the user not to store `VastPOS-Data` on the same failing USB stick as the exe; auto-backup partially mitigates.

---

## 14. Maintainability & Technical Debt

- Monolithic `app.js` (2,340 lines): rendering + validation + persistence interleaved; extracting a thin `operations.js` (sale/return/PO/adjust functions returning results) would enable tests (§12) and fix C3/C4/H4 in one place.
- **Docs actively misleading**: BACKLOG marks P2-4/P2-5/P2-12/P2-13/P2-14 and TD-1 as done; none are implemented (verified). REPORT.md asserts `sandbox:true` (it's false) and predates IndexedDB. Future maintainers will trust these trackers.
- Dead code/UI: `#btn-logout`, `#import-csv-file`, `#btn-export-csv`, `#reorder-body`, `"voided"` status filters, unused preload channels, `stripAuthFromSettings`.
- Naming residue: window title "swift Pos"; brand mix Vast/swift; junk files (`query`, `vast/`).
- Inline styles scattered in JS-generated markup (category rows, cards) vs. the otherwise disciplined CSS system.

---

## 15. Detailed Gap Analysis

Requirements→implementation consistency matrix:

| Requirement (from docs/context) | Implementation status |
|---|---|
| Sequential, gap-free invoice numbers | ❌ Non-atomic + burn-on-failure (C3) |
| Stock accuracy at point of sale | ⚠️ Guard exists but bypassable (C4) |
| Theft/shrinkage audit trail | ✅ Adjustments table + history (view capped at 50) |
| Valid refunds | ⚠️ Works once; unlimited replays (H4); refund tax uses current rate not sale-time rate (M13) |
| Access control (staff vs admin) | ❌ Enforced nowhere operationally (H3) |
| Backup/restore | ⚠️ Export ✓; restore merges instead of replacing; leaks credentials (C1, M3) |
| CSV tooling | ❌ Claimed, absent (H5) |
| Void workflow | ❌ Claimed, absent (H5) |
| Offline reliability | ✅ Strong (no network, atomic sales, persisted cart) |

---

## 16. Critical Findings

| ID | Finding | Where |
|---|---|---|
| C1 | Credential hashes exported in every backup; import can replace all users (takeover) and counters/logo | `db.js:154–169, 205–215`; `auth.js:277` unused |
| C2 | No git repository / single-copy source; live shop data inside `dist/` | repo root, `dist/VastPOS-Data/` |
| C3 | Duplicate/gapped sequential invoice numbers possible; allocation outside sale transaction | `db.js:130–135`; `app.js:823,1510,847–853` |
| C4 | Negative stock / oversell: in-transaction decrement lacks quantity guard | `app.js:807–813 vs 849–851` |

## 17. High-Priority Findings

| ID | Finding | Where |
|---|---|---|
| H1 | Stored XSS via imported `settings.logo` (and unvalidated adjustments/POs/rules on import) | `app.js:543,882`; `db.js:200–209` |
| H2 | Default `admin/admin` auto-provisioned & advertised; 4-char minimum; no lockout | `app.js:195–200`; `index.html:151`; `auth.js:43` |
| H3 | Roles enforce nothing (UI-only gating) | `app.js:1547–1551`; no checks on destructive ops |
| H4 | Returns replayable without limit (refund fraud / inventory inflation) | `app.js:1384–1386,1503–1535` |
| H5 | Docs claim done: CSV import/export, void sale, sale detail, reorder-by-supplier, lazy render — all absent/false | BACKLOG P2-4/5/12/13/14, TD-1 vs `app.js:2302–2322`, `index.html:372–375,601–636,824–826` |
| H6 | Sidebar Lock button unwired (dead) | `index.html:217–220` |
| H7 | CSP may not apply to file:// loads; no meta fallback | `main.cjs:36–45`; `index.html:<head>` |
| H8 | Tax rate >1 silently saved as 0 behind a success toast | `app.js:1925–1926` |
| H9 | Negative sell price accepted (JS validates finiteness only) → negative revenue lines | `app.js:1841,1849` |
| H10 | Stale cart pricing: product edits don't invalidate `cartCache`, so checkout stores `lines[]` at fresh prices but `subtotal/discount/tax` from stale cache — a saved sale can contradict its own line items (and the receipt) | `app.js:1854` (no invalidation), `310–321` + `701–707` (cache reads), `806–822` (split computation) |

## 18. Medium-Priority Findings

| ID | Finding |
|---|---|
| M1 | Date inconsistency: sales keyed by local date; report presets use UTC `toISOString()` → off-by-one ranges near midnight (UTC+) (`db.js:234–237` vs `app.js:2123`) |
| M2 | Esc wipes entire cart without confirmation (`app.js:2259–2261`) |
| M3 | Import merges (never removes); can rewind `lastInvoiceNumber`; no confirmation/warning dialog (`db.js:171–219`; `app.js:2100–2113`) |
| M4 | Sample products seeded into empty production catalogs (`db.js:114–125`) |
| M5 | Full-table scans in hot paths incl. per-scan barcode lookup (`app.js:619,949,1045,1343,1690,2287`) |
| M6 | Zero tests/lint/CI; no global error/unhandledrejection handlers or crash log; silent async failures |
| M7 | Unsigned installers; no update channel; no release process doc |
| M8 | Sync FS writes on main process; `approvedPaths` unbounded (session-scope) |
| M9 | Unused IPC surface (`read-file`, `show-open-dialog`, `get-app-version`) |
| M10 | `"voided"` filters reference a status nothing produces (dead path) |
| M11 | Discount stacking semantics ad-hoc (sum then clamp; display heuristics at `app.js:788–792`) — needs a stated business rule |
| M12 | Weighted-average cost corrupts if quantity ever negative (depends on C4); PO receive doesn't validate supplier-product linkage |
| M13 | Refund recomputes tax with **current** rate, not the sale's rate (`app.js:1506`) — historical refunds wrong after rate changes; restock ignores interim adjustments |
| M14 | Sidebar "Today" stats never refresh after a return (processReturn omits `renderStatusBar`) — stale revenue shown until next sale/restart (`app.js:1532` vs `863,2320,2337`) |
| M15 | Destructive deletes orphan references: supplier delete blanks PO history column and strands `supplierIds`; category delete makes products unreachable via POS tabs; no edit paths for suppliers/expenses to recover without delete+recreate (`app.js:1129–1132,439–456`) |
| M16 | Retail-essential features absent with no workaround: cash tendering/change-due (no input exists), receipt reprint or sale lookup/detail from history (`openReceipt` only called post-sale `app.js:864`), held/parked sales, day-close/Z-report — block real-counter adoption for cash shops |
| M17 | Qty steppers cap against stale cached stock after a Stock In (cache evicted only on remove/qty-0/product-delete) → cashiers blocked from selling received goods until cart item removed (`app.js:680–685,701–707`) |

## 19. Low-Priority Findings

| ID | Finding |
|---|---|
| L1 | Window title `"swift Pos"` (`main.cjs:26`) |
| L2 | Junk files: `query` ("mysql"), `vast/settings.local.json`; stale `REPORT.md` |
| L3 | `esc()` skips single quotes (safe today, fragile pattern) (`app.js:131–135`) |
| L4 | Live IndexedDB data inside `dist/` risks being shipped/shared |
| L5 | Emoji icons (toasts/payment) vs SVG icon system elsewhere |
| L6 | Inline `style=` in generated markup (categories, cards) vs CSS system |
| L7 | Barcode wedge: 50 ms budget, modifier-blind, layout-sensitive; acceptable fallback-to-search |
| L8 | Modals lack focus trap/restore (confirm, receipt) |
| L9 | Lists capped (50 sales rows, 30 POs, 50 adjustments) without paging controls (truncation noted only for sales) |
| L10 | `persistCart` quota failures swallowed silently (`app.js:86–95`) |
| L11 | Currency/tax labels: tax field labeled "(0–1)" correctly, but success toast masks coercion (ties H8) |
| L12 | No README/setup/run instructions for maintainers |
| L13 | `ensureDefaultAuth` writes creds even when operator intended a fresh secure setup; hint normalizes weak passwords |
| L14 | Auto-backup keeps a single per-day file (self-overwrite) — no rotation |
| L15 | Crash-restored carts silently revert payment method to Cash (only lines/discounts persisted) (`app.js:88–118`) |
| L16 | Zero-price product with cost > 0 renders `Infinity%` margin in catalog (`app.js:954`) |

## 20. Recommended Improvements

### Immediate (before any production use)
1. **Init git** + push to a private remote; remove `dist/` data folder from anything shareable (C2).
2. **Backup hygiene:** strip auth keys in `exportJson`; refuse `authUsers`/legacy keys in `importJson`; validate settings values (logo `data:image/` guard) and the three unvalidated tables (C1, H1).
3. **Transaction integrity:** move invoice allocation into the sale/return transaction; add in-tx quantity guard with friendly abort (C3, C4).
4. **Input truth:** reject negative sell price; clamp-or-error tax rate visibly (H8, H9).
5. **Cart price consistency:** invalidate `cartCache` on every product save/delete (or drop the cache and read prices inside one transaction at checkout so stored totals always equal Σ lineTotals) (H10, M17).
6. **Wire or remove:** sidebar Lock handler; delete/hide CSV buttons + reorder card until real (H5, H6).
7. Add `<meta>` CSP fallback; verify header CSP in DevTools (H7).
8. Force-change flow for the default account + min length 8 (H2-lite).

### High Priority
8. Define + enforce the staff permission matrix inside operation functions (H3).
9. Return ledger: track returned qty per original line; block over-return; freeze refund tax at sale-time rate (H4, M13).
10. Restore semantics: explicit "Replace all" option + confirmation; guard counter rewind (M3).
11. Truth-pass on BACKLOG/REPORT; add README (H5, L12).
12. Global error handling: `unhandledrejection` listener → toast + append to a rotating local log file via IPC (M6).
13. UI-state freshness: call `renderStatusBar` after returns/POs/adjustments; refresh stock ceilings after Stock In (M14, M17).

### Medium Priority
14. Vitest suite for money math, invoice sequencing, import validation, PO costing; wire `npm test`; ESLint (M6).
15. Local-date normalization utility used everywhere (presets included) (M1).
16. Confirm-before-clear-cart (Esc/button) or undo-toast (M2).
17. Gate sample seeding behind a "Load demo data" button in Settings (M4).
18. Indexed queries for catalog/search + barcode (`where('barcode').equals(...)`) (M5).
19. Rolling auto-backup retention (keep N days) + failure nudge banner (L14, §11).
20. Shrink IPC surface; move backup write to streaming/async (M8, M9).
21. Code signing cert + basic release checklist; optionally electron-updater later (M7).
22. Referential hygiene: block supplier/category deletes while referenced (or cascade/clean), add edit paths for suppliers/expenses (M15).
23. Counter workflow basics: sale detail modal with reprint (reuses existing receipt builder), then amount-received/change-due on checkout, then held/parked sales (M16).

### Long Term
21. Extract `operations.js` service layer (enables tests, fixes classes of bugs structurally).
22. Integer-cent money refactor if precision/multi-currency needs appear.
23. ESC/POS thermal printing via node-thermal-printer (deferred P2-11) behind the existing IPC pattern.
24. Customer/AR module (P2-9/10) once permissions and returns ledger exist.
25. Soft-delete + referential-integrity policy (usage checks before delete).

## 21. Recommended Roadmap

| Sprint | Goal | Items |
|---|---|---|
| 0 (days) | Safety net | git init + remote; remove dist data; global error logging |
| 1 (week) | Data integrity | C1/C3/C4/H10 fixes; H8/H9 validation; backup rotation |
| 2 (week) | Security | H1/H2/H3/H7; permission matrix; meta CSP verified |
| 3 (week) | Feature truth | wire/remove dead UI; returns ledger (H4/M13); restore-replace mode; UI-state freshness (M14/M17); docs pass |
| 4 (week) | Quality | test suite for core math; lint; CI on the new repo; perf pass on catalog/barcode |
| 5+ (weeks) | Counter essentials | sale detail + reprint, tendering/change-due, held sales, referential delete guards |
| Later | Growth | service-layer refactor, ESC/POS, customers/AR, signing + updates |

## 22. Risks of Leaving Issues Unresolved

- **Financial/legal:** duplicate invoice numbers undermine tax compliance the numbering system was built for (C3); replayable returns let cashiers inflate stock and pocket refunds invisibly (H4); silent tax coercion miscalculates every receipt (H8).
- **Security:** a shared/networked backup folder leaks credential hashes (C1); a crafted "restore this backup" social-engineers full takeover (C1+H1); staff have admin-equivalent power today (H3); default admin/admin on a shop-floor PC is a standing invitation (H2).
- **Operational:** oversold/negative stock corrupts costing and alerts (C4); no VCS means one bad edit or disk death ends the project (C2); dead buttons erode user trust and generate support load (H5/H6); unsigned builds trigger SmartScreen abandonment at install time (M7).
- **Maintainability:** false documentation converts every future change into archaeology (H5); untested money math makes every discount/returns change a gamble (M6).

## 23. Questions / Unknowns Requiring Human Decisions

1. **Permissions:** Which operations may *staff* perform? (Returns? Discounts >X%? Imports? Price edits?) Needed before H3 can be fixed correctly.
2. **Restore semantics:** Should import *replace* the database, merge, or offer both?
3. **Invoice rules:** Must numbering be strictly gap-free for the local tax authority? Reset yearly?
4. **Discount policy:** Can multiple auto-rules stack? Cap combined auto+manual at what value?
5. **Timezone/locale:** Single-shop country/timezone assumption OK? (Drives M1 fix.)
6. **Hardware targets:** Specific receipt printer (ESC/POS model?) and scanner models to certify?
7. **Demo data:** Keep seeds for trials or remove entirely from production builds?
8. **CSP verification outcome:** If header injection proves inert for file:// in Electron 43, meta tag becomes mandatory rather than defense-in-depth (quick DevTools check settles it).
9. **Auto-update appetite:** Manual exe swaps acceptable long-term, or invest in electron-updater + signed releases?

## 24. Final Assessment (Original Audit — Aug 21, 2026)

| Dimension | Rating | Comment |
|---|---|---|
| Architecture fit-for-purpose | ★★★★☆ | Right architecture for the problem; logic layer extraction pending |
| Feature completeness | ★★★☆☆ | Core retail loop solid; several advertised features missing |
| Security | ★★☆☆☆ | Good Electron baseline undermined by backup/credential handling and cosmetic roles |
| Data integrity | ★★★☆☆ | Transactions used, but the two money-critical sequences have holes |
| Reliability | ★★★★☆ | Offline-first done well; error surfacing weak |
| Performance | ★★★★☆ | Ample headroom for target scale |
| Testing/CI | ☆☆☆☆☆ | None |
| Documentation honesty | ★★☆☆☆ | Detailed but diverged from reality in load-bearing places |
| **Production readiness** | **Not yet** | ~2–3 focused weeks per the roadmap above reaches a defensible v1.1 |

The project's foundations are sound and worth protecting: start with git (C2), then the four Critical fixes — each is localized, testable, and low-risk to implement. Do not ship to the real shop before sprint 2 completes.

---

## 25. Second Audit — Post-Remediation Gap Analysis (Aug 26, 2026)

### 25.1 Scope

Full re-audit of the codebase after Sprints 0–4 remediation. All source files
read in full; test suite run (`npm test` — 45/45 pass); ESLint clean
(`npm run lint` — no warnings); git history verified (9 commits, clean working
tree, no remote).

### 25.2 What the Remediation Fixed Well

The four-sprint cycle addressed the original Critical/High findings solidly:

| Original ID | Status | Evidence |
|---|---|---|
| C1 (auth in backups) | ✅ Fixed | `stripAuthFromSettings()` called on export; import rejects auth keys |
| C3 (invoice race) | ✅ Fixed | Atomic allocator inside Dexie transaction |
| C4 (oversell) | ✅ Fixed | In-transaction stock re-check with abort |
| H1 (logo XSS) | ✅ Fixed | `safeProductImageSrc()` guard on logo + all images |
| H2 (default creds) | ✅ Fixed | Forced password change, min 8 chars, no default provisioning |
| H3 (roles) | ✅ Fixed | Function-level `requireAdmin()` checks on destructive ops |
| H7 (CSP meta) | ✅ Fixed | `<meta>` CSP fallback added to `index.html` |
| H8 (tax coercion) | ✅ Fixed | Range validation rejects out-of-bounds values |
| H9 (negative price) | ✅ Fixed | `unitPrice < 0` and `costPrice < 0` rejected |
| M1 (date presets) | ✅ Fixed | Local-date utility used throughout |
| M3 (import modes) | ✅ Fixed | Merge/replace UI with counter-rewind guard |
| M4 (demo seeding) | ✅ Fixed | Moved to explicit Settings button |
| M5 (barcode scan) | ✅ Fixed | Indexed `where('barcode').equals()` query |

The test suite (`logic.test.mjs` + `db.test.mjs`) covers all 13 exported
functions from `logic.js` (100%) and 2 critical functions from `db.js`
(invoice allocation + import). ESLint passes clean.

### 25.3 New Findings — Post-Remediation

These findings are NEW — not present in the original audit, discovered during
this second pass:

#### SEC-1 — Timing-Side-Channel on Password Verification (HIGH)

- **Location:** `js/auth.js:182`
- **Problem:** `verifyUserPassword` compares PBKDF2 hashes using JavaScript
  `===`, which short-circuits on the first differing byte. An attacker measuring
  response time can reconstruct the hash character-by-character. While PBKDF2
  is computationally expensive (120k iterations), the timing leak is still
  exploitable over multiple attempts.
- **Fix:** Replace `===` with a constant-time comparison: iterate over every
  byte of both hashes, XOR and accumulate, then compare the accumulator to 0.
- **Effort:** S (30 min)

#### SEC-2 — Stock Adjustment Missing Admin Gate (MEDIUM)

- **Location:** `js/app.js:2788–2811`
- **Problem:** The stock adjustment form submit handler has no `requireAdmin()`
  check. While the UI hides the Stock Alerts panel button for staff users
  (`app.js:303`), the underlying DOM is still present and accessible via
  browser console. A staff user who knows the element ID can submit the
  adjustment form directly.
- **Fix:** Add `if (!(await requireAdmin("Adjusting stock"))) return;` at the
  top of the adjustment submit handler, matching the pattern used in the
  product form (`app.js:2388`).
- **Effort:** S (10 min)

#### SEC-3 — Hardcoded Default Credentials in Source (LOW)

- **Location:** `js/auth.js:11–12`
- **Problem:** `DEFAULT_USERNAME = "admin"` and `DEFAULT_PASSWORD = "admin"`
  are visible in the source code. While forced password change mitigates
  runtime risk, anyone with access to the repo or the exe can see the
  defaults. For legacy installs that haven't been upgraded, this is a
  standing credential.
- **Fix:** Store the default hash (computed once) rather than plaintext.
  Better yet, remove the defaults entirely and require fresh account creation
  on first run (which is already the behavior post-remediation for new
  installs).
- **Effort:** S (15 min)

#### SEC-4 — SVG Accepted for Logo Upload (LOW)

- **Location:** `index.html:1136`
- **Problem:** The file accept list includes `image/svg+xml`. SVGs can contain
  `<foreignObject>` with embedded HTML or exfiltration payloads via `<image>`
  href attributes. While the CSP blocks inline script execution, SVGs are
  still a larger attack surface than raster images.
- **Fix:** Remove `image/svg+xml` from the `accept` attribute. The logo
  upload path doesn't need SVG support.
- **Effort:** S (5 min)

#### SEC-5 — Supplier Deletion Lacks Confirmation (LOW)

- **Location:** `js/app.js:1356–1360`
- **Problem:** Deleting a supplier fires immediately after `requireAdmin()`
  passes — no confirmation dialog. A misclick permanently loses the supplier
  record with no undo.
- **Fix:** Wrap the delete in a `confirmModal()` call matching the product
  delete pattern.
- **Effort:** S (15 min)

#### ARCH-1 — `app.js` Is Still a 2,986-Line Monolith (HIGH — structural)

- **Location:** `js/app.js` (entire file)
- **Problem:** After remediation, `app.js` grew from 2,340 to 2,986 lines.
  It handles ALL 9 panel renderers, ALL event wiring, ALL form processing,
  cart logic, checkout, returns, reports, settings, modals, toasts,
  pagination, keyboard shortcuts, CSV import/export, backup/restore UI,
  demo data loading, and theme switching. This is the root cause of
  difficulty in testing, modifying, and maintaining the app.
- **Fix:** Decompose into ~8 modules by panel: `checkout.js`, `catalog.js`,
  `stock.js`, `returns.js`, `reports.js`, `settings.js`, `suppliers.js`,
  `ui-utils.js`. Extract shared utilities (`esc()`, category rendering,
  modal/toast helpers) into `ui-utils.js`.
- **Effort:** L (2–3 days)

#### ARCH-2 — Duplicated Code Patterns (MEDIUM)

| Pattern | Locations | Lines |
|---------|-----------|-------|
| `esc()` HTML escaping | `app.js:235–240`, `charts.js:3–8` | Identical |
| Category list rendering | `app.js:604–619`, `621–639`, `641–658` | 3 near-identical |
| Add category logic | `app.js:660–675`, `677–691` | 95% identical |

- **Fix:** Extract `esc()` to `logic.js` as a shared utility. Parameterize
  category rendering to eliminate the two duplicate functions.
- **Effort:** S (1 hr)

#### ARCH-3 — Excessive Global Mutable State (MEDIUM)

- **Location:** `js/app.js:178–182, 225, 186, 1394–1395, 696`
- **Problem:** 15+ module-level `let` variables (`cart`, `cartCache`,
  `posCategoryFilter`, `settings`, `paginationState`, `lastReportSales`,
  `lastReportRange`, `productFormImage`, etc.) mutated freely across
  functions. Makes the code fragile, hard to reason about, and impossible
  to unit test.
- **Fix:** Group related state into a single state object; or use a simple
  pub/sub pattern for reactive updates.
- **Effort:** M (part of ARCH-1 decomposition)

#### ARCH-4 — Magic Numbers Throughout `app.js` (LOW)

- **Problem:** Dozens of unexplained constants: `50` (max sales), `15`
  (top products), `10` (returnable items), `8` (hbar max), `20` (page
  size), `150`/`180` (debounce ms), `50` (barcode buffer), `4_000_000`
  (backup cap), `256 * 1024` (error log cap), `7` (retention days).
- **Fix:** Extract to named constants at the top of each module.
- **Effort:** S (1 hr)

#### ERR-1 — Bootstrap IIFE Lacks Error Handling (MEDIUM)

- **Location:** `js/app.js:2971–2986`
- **Problem:** The IIFE that bootstraps the app has no try/catch. If
  `initDefaults()` or `loadSettings()` throws, the entire app fails
  silently with a blank screen.
- **Fix:** Wrap the IIFE body in try/catch; on catch, show a fatal error
  modal with the error message.
- **Effort:** S (15 min)

#### TEST-1 — `auth.js` Is 0% Tested (HIGH)

- **Location:** `js/auth.js` (307 lines, 17 exported functions)
- **Problem:** The entire authentication module — PBKDF2 hashing, login
  verification, password change, user CRUD, RBAC, forced password change,
  legacy migration — has zero test coverage. A regression here could
  silently break login security.
- **Fix:** Add test suite for `auth.js` using WebCrypto API mocks or
  jsdom. Prioritize: `verifyLogin`, `changePassword`, `addUser`,
  `removeUser`, `isDefaultPasswordActive`.
- **Effort:** M (4 hrs)

#### TEST-2 — `db.js` Is ~13% Tested (MEDIUM)

- **Location:** `js/db.js` (308 lines, 15 exported functions)
- **Problem:** Only `allocateInvoiceNumberTx` and `importJson` are tested.
  Untested critical functions: `exportJson` (should verify auth stripping),
  `getSetting`, `setSetting`, `initDefaults`, `seedDemoProducts`,
  `formatMoney`, `todayISODate`.
- **Fix:** Add tests for `exportJson` auth stripping, `formatMoney` edge
  cases, `initDefaults` behavior, settings persistence round-trip.
- **Effort:** M (3 hrs)

#### TEST-3 — No E2E / Browser Tests (HIGH)

- **Location:** `js/app.js` (2,986 lines — the entire UI)
- **Problem:** All rendering, event handling, and DOM interaction is
  untested. Critical user flows (complete sale, process return, stock
  adjustment, report generation) have zero automated validation.
- **Fix:** Add Playwright or Cypress E2E tests for the 5 critical flows:
  checkout, return, stock-in, adjustment, and report generation.
- **Effort:** L (1–2 days per flow)

#### TOOL-1 — No CI/CD Pipeline (HIGH)

- **Location:** repo root (no `.github/workflows/`, `.gitlab-ci.yml`, etc.)
- **Problem:** Tests must be run manually with `npm test`. Nothing prevents
  a broken commit from being shipped. No automated quality gate exists.
- **Fix:** Add GitHub Actions workflow: lint + test on every push/PR.
- **Effort:** S (2 hrs)

#### TOOL-2 — ESLint Doesn't Cover Test or Electron Files (MEDIUM)

- **Location:** `eslint.config.mjs` (scope: `js/**/*.js` only)
- **Problem:** `tests/**/*.mjs`, `main.cjs`, and `preload.js` are outside
  lint scope. Test files have no lint enforcement.
- **Fix:** Extend ESLint config to cover `tests/**/*.mjs` (add Node
  globals). Add a separate CommonJS config block for `main.cjs`.
- **Effort:** S (30 min)

#### TOOL-3 — No Prettier / Formatting Enforcement (MEDIUM)

- **Problem:** No `.prettierrc`, no `.editorconfig`, no pre-commit hooks.
  Code formatting relies on developer discipline.
- **Fix:** Add `.prettierrc` with project conventions. Optionally add
  `husky` + `lint-staged` for pre-commit enforcement.
- **Effort:** S (30 min)

#### TOOL-4 — No `engines` Field in `package.json` (LOW)

- **Problem:** Node.js version requirement (18+) is documented in README
  but not enforced in `package.json`. `npm install` on Node 16 may produce
  confusing failures.
- **Fix:** Add `"engines": { "node": ">=18" }` to `package.json`.
- **Effort:** S (5 min)

### 25.4 Updated Final Assessment

| Dimension | Original (Aug 21) | Current (Aug 26) | Change |
|---|---|---|---|
| Architecture fit-for-purpose | ★★★★☆ | ★★★★☆ | — |
| Feature completeness | ★★★☆☆ | ★★★★☆ | +1 (dead UI wired, returns ledger, CSV, voids) |
| Security | ★★☆☆☆ | ★★★★☆ | +2 (backup auth stripped, roles enforced, CSP verified) |
| Data integrity | ★★★☆☆ | ★★★★★ | +2 (atomic invoices, stock re-check, return tracking) |
| Reliability | ★★★★☆ | ★★★★☆ | — (error logging improved, but bootstrap gap remains) |
| Performance | ★★★★☆ | ★★★★☆ | — (indexed barcode added, but scan path still full-table fallback) |
| Testing/CI | ☆☆☆☆☆ | ★★☆☆☆ | +2 (Vitest suites exist, but auth/UI untested, no CI) |
| Documentation honesty | ★★☆☆☆ | ★★★★☆ | +2 (README current, old docs marked obsolete, audit trail exists) |
| **Production readiness** | **Not yet** | **Conditional** | Ready for single-PC use with noted gaps |

**Honest verdict:** The remediation sprints were effective. The app is now
functional and reasonably secure for small-scale single-PC use. The remaining
gaps (timing-safe comparison, monolithic `app.js`, 0% auth test coverage,
no CI/CD) are real but not deployment-blocking for a single-shop install.
They become critical if the app is ever shared, multi-site, or used as a
basis for further development.
