# Vast POS — Complete Project Overview

**Document purpose:** A factual, code-verified description of what this project *is* — its purpose, architecture, data model, features, workflows, security model, and build system. Every claim below was verified against the actual source on 2026-08-21.

Companion document: [`CODEBASE_AUDIT_REPORT.md`](./CODEBASE_AUDIT_REPORT.md) (findings, risks, recommendations).

> **⚠ Historical document (Aug 2026 remediation).** This overview was verified against
> the source on **2026-08-21, before the audit remediation sprints** tracked in
> [`IMPLEMENTATION_BACKLOG.md`](./IMPLEMENTATION_BACKLOG.md). It no longer reflects
> current reality:
>
> - The folder **is now a git repository** with sprint history and a pre-audit tag;
>   junk files (`query`, `vast/`) and live data under `dist/` were removed.
> - A **README.md**, Vitest suite (`tests/`), ESLint config (`eslint.config.mjs`) and a
>   pure, unit-tested business-logic module (`js/logic.js`) now exist.
> - First run **no longer auto-provisions admin/admin** — the operator creates their own
>   login (min 8 chars); legacy installs are forced through a password change.
> - All previously dead UI is implemented (sidebar Lock, CSV import/export, reorder-by-
>   supplier report, sale detail + void); returns track per-line returned quantities at
>   the original tax rate; imports validate all seven record types; roles gate operations.
> - Findings C1–C4, H1–H9 (minus H6, resolved via T-010) and M1/M3–M5 were fixed across
>   Sprints 0–4 — see the Sprint Completion Log in `IMPLEMENTATION_BACKLOG.md`.
>
> Read `README.md` for setup/run instructions and current behavior.

---

## 1. What the Project Is

**Vast POS** is an **offline, single-PC Point-of-Sale desktop application** for a spare-parts retail shop, built as an **Electron** app with vanilla JavaScript (no framework, no bundler, no server, no database server).

- **Brand:** "Vast POS" (window title fixed in `main.cjs` during the Aug 2026 audit remediation)
- **Target user:** Owner/operators of a small spare-parts shop; cashier + owner on the same PC
- **Deployment:** Windows portable `.exe` and NSIS installer, produced by electron-builder
- **Networking:** None. `connect-src 'none'` in CSP; no HTTP calls anywhere. Fully offline by design
- **Multi-user:** Local username/password logins (admin/staff roles) stored in the local DB
- **Current version:** 1.0.0 (`package.json`), with built artifacts present in `dist/`

---

## 2. Repository Layout

```
POs/
├── main.cjs              # Electron main process (179 lines)
├── preload.js            # contextBridge IPC surface (16 lines)
├── index.html            # Entire SPA markup: login gate, 9 panels, modals, SVG sprite (1,239 lines)
├── css/
│   └── pos.css           # Full design system: variables, dark/light themes, components, print CSS (1,406 lines)
├── js/
│   ├── db.js             # Dexie/IndexedDB layer: schema v1–v4, settings, seeds, export/import, utils (237 lines)
│   ├── auth.js           # Multi-user auth: PBKDF2 hashing, sessions, user CRUD (283 lines)
│   ├── charts.js         # Dependency-free SVG bar / hbar / donut charts (186 lines)
│   └── app.js            # All application logic & rendering (2,340 lines)
├── package.json          # Scripts: start / dist; electron-builder config
├── package-lock.json
├── BACKLOG.md            # Development tracker (claims vs. reality diverge — see audit)
├── REPORT.md             # Older review doc (partially stale)
├── .gitignore            # node_modules/, dist/  (NOTE: folder is NOT a git repository)
├── query                 # Junk file containing the text "mysql"
├── vast/
│   └── settings.local.json  # AI-assistant tool permissions config (committed by accident)
├── node_modules/         # electron 43.3.0, electron-builder 26.15.3, dexie 4.0.10 (+ transitive deps)
└── dist/
    ├── Vast POS 1.0.0.exe          # Portable build (~71 MB)
    ├── Vast POS Setup 1.0.0.exe    # NSIS installer
    └── VastPOS-Data/               # ⚠ Live user-data folder (IndexedDB, caches) from running the portable exe here
```

There is **no git history**, **no README**, **no tests**, **no lint config**, and **no CI**.

---

## 3. Technology Stack

| Layer | Technology | Notes |
|---|---|---|
| Runtime | Electron 43.3.0 | Chromium + Node; very recent major |
| UI | Vanilla JS ES modules, single HTML page | No framework, no bundler |
| Persistence | Dexie 4.0.10 over IndexedDB | Imported directly from `node_modules/dexie/dist/dexie.mjs` (`js/db.js:2`) |
| Auth | WebCrypto PBKDF2-SHA256, 120,000 iterations | Hashes stored in the DB `settings` table |
| Charts | Hand-written inline SVG (`js/charts.js`) | Zero dependencies, theme-aware |
| Packaging | electron-builder 26.15.3 | Portable + NSIS x64 targets; `files` whitelist includes only `dexie/dist` from node_modules |
| Styling | Single CSS file, CSS custom properties | Light/dark themes via `[data-theme]`; dedicated `@media print` rules |

---

## 4. Architecture

### 4.1 Process model

```
┌───────────────────────────── Main process (main.cjs) ─────────────────────────────┐
│ • Window lifecycle, menu (File/View), single-instance lock                        │
│ • CSP header injection via webRequest.onHeadersReceived                           │
│ • IPC handlers: file dialogs, save/read file, auto-backup folder config,          │
│   auto-save-backup, window icon, print                                            │
│ • Portable-mode userData redirect                                                 │
└───────────────────────────────▲────────────────────────────────────────────────────┘
                                │ ipcRenderer.invoke / contextBridge (preload.js)
┌───────────────────────────────┴────────────────────────────────────────────────────┐
│ Renderer (index.html + js/*.js, ES modules)                                       │
│ • app.js: all UI rendering + business logic (monolith)                            │
│ • db.js: Dexie schemas, settings helpers, JSON export/import                      │
│ • auth.js: PBKDF2 login/session/user management                                   │
│ • charts.js: SVG chart renderers                                                  │
│ • IndexedDB "VastPOS": products, sales, suppliers, expenses, adjustments,         │
│   purchaseOrders, discountRules, settings                                         │
│ • localStorage: theme, persisted cart, auto-backup status marker                  │
│ • sessionStorage: auth session flags                                              │
└────────────────────────────────────────────────────────────────────────────────────┘
```

Security posture of the window (`main.cjs:27–32`):
- `nodeIntegration: false`, `contextIsolation: true`
- `sandbox: false` (comment claims preload needs `require`; see audit — this is unnecessary for the current preload)
- All FS access goes through main-process IPC; renderer-supplied paths are only honored if previously returned by a native dialog in the same session (`approvedPaths`, `main.cjs:17, 54–75`)

### 4.2 IPC surface (preload.js ↔ main.cjs)

| Channel | Purpose | Used by app.js? |
|---|---|---|
| `show-save-dialog` / `save-file` | Manual backup export | ✅ |
| `show-open-dialog` / `read-file` | File open/read | ❌ exposed but unused |
| `get-app-version` | Version display | ❌ exposed but unused |
| `print-receipt` | `webContents.print` (silent option, background on) | ✅ |
| `get/set/clear-auto-backup-folder`, `auto-save-backup` | Daily JSON backup to chosen folder | ✅ |
| `set-window-icon` | Reflect business logo onto OS window | ✅ |

### 4.3 Renderer module responsibilities

- **`db.js`** — Dexie schema versions 1→4 (additive indexes only), settings get/set helpers, default settings + sample-product seeding, `nextInvoiceNumber()` (counter in settings), JSON export (whole DB incl. settings) and import (validated for 4 record types; raw put for 3 others; settings merged verbatim), `formatMoney` (Intl), `todayISODate` (**local** date string).
- **`auth.js`** — first-run setup creates an account; login verifies PBKDF2 hash (dummy-hash on unknown user for timing symmetry); session = two sessionStorage flags; user CRUD guarded by role checks *inside this module*; legacy single-user credential migration; `stripAuthFromSettings()` helper (**never called anywhere**).
- **`charts.js`** — `renderBarChart`, `renderHBarChart`, `renderDonutChart`; escape helper; colors read from CSS variables at render time.
- **`app.js`** — everything else: toasts, modals, collapsibles, navigation with lazy per-panel renders, cart (Map + product cache + localStorage persistence), checkout, receipt builder/print, catalog CRUD, stock alerts & adjustments, suppliers, expenses, reports (KPIs + 4 charts + 2 tables), returns search/process, purchase orders (weighted-average costing), discount-rules engine, category managers, logo/product-image handling (data URLs), settings forms, auto-backup orchestration, keyboard shortcuts, barcode-wedge listener, global `renderAll`.

---

## 5. Data Model (IndexedDB "VastPOS")

Schema evolution (all additive; `js/db.js:6–52`):

| Ver | Change |
|---|---|
| 1 | Core 7 tables |
| 2 | + `discountRules` |
| 3 | + `sales.originalSaleId` index (return lookups) |
| 4 | + `sales.status` index (returns list / void filters) |

### Tables & fields (as actually written by the code)

**products** — `id` (UUID, PK), `sku` (indexed), `category` (indexed), `*supplierIds` (multi-entry), `name`, `unitPrice`, `costPrice`, `quantity`, `reorderLevel`, `barcode`, `image` (data URL ≤256 KB)
**sales** — `id`, `invoiceNumber` (`INV-00001`, indexed), `createdAt` (ISO, indexed), `createdAtDate` (`YYYY-MM-DD` local, indexed), `originalSaleId` (indexed), `status` (`completed` | `return` | …, indexed), `paymentMethod` (cash/card/mobile/other), `subtotal`, `discount`, `discountType`, `discountValue`, `autoDiscount`, `appliedRules[] {name,amount}`, `tax`, `total`, `lines[] {productId, sku, name, unitPrice, costPrice, qty, lineDiscount, lineTotal}` (returns store negated qty/lineTotal/total)
**suppliers** — `id`, `name`, `phone`, `notes`
**expenses** — `id`, `date` (YYYY-MM-DD, indexed), `amount`, `category`, `description`
**adjustments** — `id`, `productId` (indexed), `createdAt` (indexed), `delta`, `oldQty`, `newQty`, `reason` (count_correction/damage/theft/return_to_supplier/other), `note`
**purchaseOrders** — `id`, `supplierId` (indexed), `createdAt` (indexed), `status` (`received`, indexed), `date`, `ref`, `lines[] {productId, qty, costPrice}`
**discountRules** — `id`, `scope` (cart|product, indexed), `active` (**integer 1/0**, indexed), `name`, `type` (pct|fixed), `value`, `productId?`, `minQty?`, `minAmount?`

**settings** (key-value) — observed keys:
`shopName`, `slogan`, `currency` (ISO code), `taxRate` (**fraction** 0–1), `lastInvoiceNumber` (integer counter), `categories[]`, `expenseCategories[]`, `logo` (data URL ≤512 KB or null), `receiptAddress`, `receiptFooter`,
`authUsers[] {id, username, salt(b64), hash(b64), iterations, role(admin|staff), createdAt}` *(plus legacy `authUsername/authSalt/authHash/authIterations`, nulled after migration)*.

### Referential behavior
No foreign-key enforcement (IndexedDB limitation, unmitigated): deleting a product leaves dangling IDs in sales lines, adjustments, discount rules, and PO lines; deleting a supplier leaves orphaned `supplierIds` entries on products and POs. Renderers defend with fallback labels (`nameMap[id] || id`).

---

## 6. Storage Locations at Runtime

| What | Where |
|---|---|
| IndexedDB + caches (installed) | `%APPDATA%\<appName>\` (Electron userData) |
| IndexedDB + caches (portable exe) | `<exe folder>\VastPOS-Data\` — via `PORTABLE_EXECUTABLE_DIR` redirect (`main.cjs:9–11`). Copying exe + folder migrates the shop |
| Auto-backup folder choice | `<userData>\autobackup.json` (main-process only) |
| Daily backup file | `<chosen folder>\vast-pos-backup-YYYY-MM-DD.json` (overwritten once/day; forced runs overwrite immediately) |
| Theme / cart / backup-run marker / ≤4 MB safety-copy of backup | `localStorage`: `vast_theme`, `vast_pos_cart`, `vast_autobackup_last`, `vast_pos_local_backup` |
| Login session | `sessionStorage`: `vast_auth_session=1`, `vast_auth_user_id` (cleared on window close) |

---

## 7. Security Model (as implemented)

1. **Login gate** overlays the app until authenticated; first run auto-provisions **admin/admin** and the login screen prints that fact (`index.html:151`).
2. Passwords hashed PBKDF2-SHA256, 120k iterations, random 16-byte salt; minimum length 4; unknown usernames burn a dummy hash (timing).
3. Sessions are sessionStorage-scoped (die with the window); explicit "Lock app now" in Settings; **no idle timeout**.
4. Roles: `admin` sees the user-management section; `staff` accounts can be created. **No operation in the app is actually gated by role besides viewing that section.**
5. Renderer↔FS: only dialog-approved paths writable/readable; auto-backup folder chosen via native directory dialog.
6. CSP declared via header injection: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'`. No `<meta>` CSP fallback in the HTML.
7. Images (logo, product photos) accepted only as `data:image/*` data URLs from local file picks, size-capped (512 KB / 256 KB). Product thumbs additionally re-validate with `safeProductImageSrc()` before HTML interpolation; **the logo does not get that guard**.
8. HTML escaping via `esc()` (`&`, `<`, `>`, `"`) applied to nearly all user strings in template literals.

---

## 8. Feature Inventory (verified against code)

### Working end-to-end
| Area | Details |
|---|---|
| Checkout | Product grid w/ category tabs + debounced search (name/SKU/barcode/category), stock pills, click-to-add, qty stepper w/ stock ceiling, line discounts (%/fixed), manual cart discount (%/fixed, clamped), automatic discount rules, configurable tax (fraction), payment-method picker (cash/card/mobile/other), F10 checkout |
| Sales records | Sequential `INV-#####` numbering, full line snapshot incl. per-line cost price, status `completed`, stock decremented in a Dexie transaction, cart persisted to localStorage across crashes/restarts |
| Receipt | Modal receipt (logo, slogan, address, itemized lines, discounts, tax, total, payment method, custom footer), Electron print via `webContents.print` with `@media print` isolating `#print-root`; browser fallback via `window.print()` |
| Products | CRUD with SKU-uniqueness check, categories select, cost price, reorder level, barcode field, photo upload (data URL, size/type checked), supplier multi-select, margin column in catalog |
| Stock In (PO) | Multi-line receive: supplier, date, ref; per-line qty & unit cost; **weighted-average cost recalculation**; history table (last 30) with computed totals |
| Stock alerts | Items ≤ reorder level, badge states, inline adjustment form (±delta, reason codes, note) written atomically with the qty change; adjustable history table (last 50) |
| Returns | Search by exact date / exact invoice / prefix / bare number; line-select checkboxes; confirm; creates negative `status:"return"` sale linked via `originalSaleId`; restocks; recent-returns list resolves original invoice numbers |
| Suppliers | Add/remove; linked to products (multi-select) and POs |
| Expenses | Add/remove, category select with inline add-category, date-sorted list |
| Reports | Date-range (presets Today/Week/Month/Last-month + custom), KPI row (sales count, revenue incl. returns, COGS, gross/net profit, expenses), daily revenue bars (zero-filled days), profit-mix donut (negative-profit variant), top-products hbar + margin table, payment-mix donut, recent-sales table (cap 50 w/ truncation notice) |
| Settings | Shop name/slogan, currency code (uppercased, 3 chars), tax rate (0–1), receipt address/footer, logo upload/remove (also sets window icon), product-category manager, expense-category manager |
| Users | First-run creation, login, change own username/password (re-auth required), admin: add/remove users, last-admin & self-removal protections |
| Backup | Manual export (native save dialog / browser download), JSON import with per-record validation for products/sales/suppliers/expenses, merge semantics, results toast; **auto-backup on startup, once per day, to user-chosen folder, status shown in Settings** |
| Discounts | Rules engine: % or fixed, cart-scope (min amount) or product-scope (min qty, specific product), toggle active/inactive, stacked then clamped to subtotal, itemized on cart + receipt |
| UX infra | Toasts (success/error/info), custom confirm modal, collapsible cards, dark/light theme persisted & flash-free on boot, SVG icon sprite, keyboard shortcuts (F2 focus search, Enter adds top result, F10 checkout, Esc clears cart), barcode-wedge capture (≤50 ms keystroke bursts ending in Enter → SKU/barcode exact match, else fills search) |

### Behavior notes & verified edge cases (feature internals)

| Feature | Verified internal behavior |
|---|---|
| Cart pricing | Totals render from an in-memory `cartCache` snapshot taken when the item was added. Editing a product's price/stock while it sits in the cart does **not** invalidate that snapshot — checkout then stores `lines[]` priced at fresh DB values but `subtotal/discount/tax/total` computed from stale cached values (mismatch possible inside one saved sale) |
| Cart restore | On crash-restart, lines clamp to current stock and drop out-of-stock items silently; **payment method reverts to Cash** (only lines + line discounts persist) |
| Stock ceiling | Qty stepper caps against the cached quantity, not live stock — restocking via Stock In doesn't raise the cap until the cache entry is evicted |
| Returns | Refund = selected `lineTotal`s × (1 + **current** taxRate); original stays `completed` and can be returned again; sidebar "Today" stats are **not** refreshed by a return (only sales/bootstrap do) |
| Discount rules | Product-scope with empty product = every line; per-line clamping for fixed amounts; final combined discount clamped to subtotal so totals can't go negative; `%` values above 100 allowed at the form level but neutralized by the clamp |
| Reports accounting | Two parallel views intentionally: headline Revenue/Gross/Net include negative return totals; charts use completed-only with COGS from each sale's **snapshot** cost price (not current product cost); margin column divides by unit price with no zero-price guard (`0` price + cost > 0 renders `Infinity%`) |
| Invoice numbers | Allocated before/outside the sale transaction (see audit C3); returns consume invoice numbers too |
| Categories | Deleting a category leaves existing products pointing at the removed string; those products become unreachable via POS tabs/filter but remain searchable |
| Suppliers | Add/remove only — **no edit**; deleting a supplier orphans `supplierIds` on products and blanks the supplier column in PO history |
| Expenses / products | Create/delete only — no edit paths anywhere |

### Deliberately absent (product-level gaps, not bugs)
Cash tendering & change calculation · receipt reprint / sale lookup & detail view · held/parked sales · day-close / Z-report / float management · customer & accounts-receivable · stock-count sessions (beyond inline adjustments) · barcode label printing · price tiers · tax classes/exemptions · split payments · supplier & expense editing · multi-branch anything.

### Present in UI/docs but NOT functional (verified dead)
| Item | Evidence |
|---|---|
| **Sidebar "Lock" button** | `#btn-logout` (`index.html:217`) has **zero** event listeners |
| **Import CSV button** | `#import-csv-file` input (`index.html:372–375`); no JS references CSV anywhere |
| **Export CSV button** | `#btn-export-csv` (`index.html:824–826`); no handler |
| **Reorder-report-by-supplier table** | `#reorder-body` (`index.html:620–636`) — no rendering function exists; card is permanently empty |
| **Sale detail view / Void sale** | BACKLOG P2-4/P2-5 marked done; neither exists. Recent-sales rows have an inert trailing cell; `status:"voided"` is filtered for in three places but **nothing can ever produce it** |
| **Auth-hashing scrub for backups** | `stripAuthFromSettings()` defined (`auth.js:277`) but never imported/called — exports contain `authUsers` hashes |

---

## 9. Key Workflows (traced end-to-end)

### Boot (`app.js:2325–2340`)
initDefaults (seed settings + 5 sample products if catalog empty) → loadSettings → restoreCart (clamps to current stock) → set date fields → wire collabsibles/events/keyboard → initAuthGate (**auto-create admin/admin if no users**) → if session active: enterApp + renderAll → renderStatusBar → fire-and-forget daily auto-backup.

### Checkout (`completeSale`, `app.js:803–865`)
Guard cart non-empty → per-line re-read product & reject if qty exceeds stock → compute totals (cached product prices; line discounts; manual discount; active discount rules; tax on discounted base) → allocate invoice number (**before** the transaction) → transaction: re-fetch each product, decrement quantity (no re-validation inside tx), insert sale → clear discount inputs → clearCart → refresh POS/catalog/stock/status bar → open receipt modal.

### Return (`processReturn`, `app.js:1503–1535`)
Refund = selected lineTotals × (1 + **current** taxRate) → build negated sale (`status:"return"`, new invoice number) → transaction: increment stock by original qtys, insert → refresh stock/catalog/reports/recent-returns → toast with refund amount. Original sale remains `completed` and **remains returnable again**.

### Stock-in (`po-form` submit, `app.js:2175–2212`)
Read lines straight from DOM → transaction: per line compute new weighted-average cost `(oldCost·oldQty + newCost·qty)/(oldQty+qty)` and add qty; insert PO (`status:"received"`).

### Adjustment (`adj-form` submit, `app.js:2144–2167`)
Validate resulting qty ≥ 0 → transaction: apply delta + append audit row (old/new qty, reason, note).

### Backups
Manual export = full-JSON dump (all tables **and all settings rows, including `authUsers`**) via native dialog. Import = JSON.parse → transactional merge: validate 4 record types, bulkPut 3 types raw, merge settings verbatim (can rewrite credentials, counters, logo). Auto-backup = same JSON to configured folder once per day on launch; result marker kept in localStorage; ≤4 MB mirror attempted in localStorage.

### Printing
Receipt HTML duplicated into hidden `#print-root`; Electron path hides modal, calls `webContents.print({silent:false, printBackground:true})`; CSS `@media print` hides `.no-print` and pins `#print-root`.

---

## 10. Build & Distribution

- `npm start` → `electron .`; `npm run dist` → `electron-builder --win --x64`
- `build.files` whitelists app sources + `node_modules/dexie/dist/**` (required because of the direct relative import)
- Targets: **portable** exe and **NSIS** installer (assisted mode, choosable install dir); no code signing, no auto-update, no publishing config
- Portable builds keep all data beside the exe (`VastPOS-Data`), enabling USB-stick-style migration
- Built artifacts (v1.0.0 portable + setup + blockmap) already exist in `dist/`, alongside a live data folder from a test run

## 11. Operational Characteristics & Constraints

- **Single instance** enforced; second launch focuses existing window
- **No network** at all — no telemetry, no update check, no NTP reliance beyond local clock
- **Scale assumptions:** full-table `toArray()` scans in POS list, catalog, stock, rule/product selects, and barcode matching — comfortable to a few thousand products/sales; reports and status bar use indexed date queries
- **Money handling:** floats throughout (no integer cents); Intl currency formatting; tax stored as a fraction
- **Dates:** sales carry both ISO timestamp and local calendar-day string; report *presets* are computed with UTC `toISOString()` — a known internal inconsistency (see audit §M1)
- **Accessibility (partial):** aria-live on cart/toasts/status, aria-labels on icon buttons, roles on tabs/dialogs; modals lack focus traps
- **Docs:** `BACKLOG.md` (tracker, last updated 2026-05-28) and `REPORT.md` (older review) — several "[x] done" claims are contradicted by the code (detailed in the audit)
