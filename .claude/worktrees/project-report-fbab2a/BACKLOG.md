# Vast POS — Implementation Backlog

**Last updated:** 2026-08-24  
**Target:** Single-PC offline Electron app (multi-branch deferred)  
**Status legend:** `[ ]` todo · `[x]` done · `[~]` partial / has known issues

> **Truth pass (T-011, Aug 2026):** this backlog predates the code audit and is now
> superseded by `IMPLEMENTATION_BACKLOG.md`, which tracks the audit-derived remediation
> sprints (all four sprints completed Aug 2026). Statuses below were re-verified against
> the actual code: P2-4/P2-5/P2-12/P2-13/P2-14 were previously marked done while the UI
> was dead — they are genuinely implemented since the Sprint 3 remediation. TD-1 was
> downgraded to partial (see note). P3-4 is done (Vitest suite in `tests/`).

---

## Current development state (honest assessment)

### What is fully working
- IndexedDB persistence via Dexie — all data survives restarts
- Product catalog CRUD with SKU uniqueness enforcement
- POS checkout: search, add to cart, qty stepper, cart-level and line-level discounts, tax, complete sale
- Stock auto-decrement on sale
- Sequential invoice numbering (INV-00001…)
- Barcode scanner input (HID wedge, 50ms buffer)
- Keyboard shortcuts: F2, Enter, F10, Escape
- Purchase order / stock-in with weighted-average cost update
- Stock alerts panel with inline adjustment form (reason codes, stored in `adjustments` table)
- Returns: find by invoice or date, select lines, restock, create negative sale record
- Supplier directory (add / remove)
- Supplier–product link (multi-select on product form)
- Expenses (add / remove, date-sorted)
- Reports: revenue, COGS, gross profit, net profit, top products with margin, recent sales list
- Sidebar status bar (today's sales count + revenue)
- Toast notifications (replaces all `alert()` calls)
- Collapsible form cards
- Light / dark theme toggle, persisted in localStorage
- Custom table styles: sticky header, striped rows, hover, icon action buttons
- SVG icon system (inline sprite, no external dependency)
- Export backup via native save dialog (Electron IPC) or browser download fallback
- Import backup with per-record schema validation
- `preload.js` contextBridge for file dialogs
- `crypto.randomUUID()` throughout

### Known bugs and incomplete implementations

**BUG-1 — `deleteProduct` still uses `confirm()`**  
`deleteProduct` in `app.js` calls `confirm("Delete this product?...")` — the one remaining native dialog that was not converted to a toast/modal. Inconsistent with the rest of the UI.

**BUG-2 — `processReturn` uses `confirm()`**  
`renderReturnResults` calls `confirm("Process return and restock selected items?")` — same issue.

**BUG-3 — PO line index bug on removal**  
`poLines` array uses a captured `idx` at creation time. When a line is removed with `poLines.splice(idx, 1)`, subsequent lines still hold their original `idx` values. Removing a middle line corrupts the index mapping — the wrong line gets updated on change events.

**BUG-4 — `renderStatusBar` loads all sales into memory**  
`db.sales.toArray()` fetches every sale ever recorded just to count today's. After a year of operation this is a full table scan on every sale completion. Should use a date-indexed query.

**BUG-5 — `renderReports` loads all sales into memory**  
Same pattern — `db.sales.toArray()` then filters in JS. Should use Dexie's `where('createdAt').between()` with the ISO date index.

**BUG-6 — Cart subtotal recalculates by fetching DB on every render**  
`cartSubtotal()` does `db.products.get()` for every cart line on every render call. With 10 items in the cart this is 10 DB reads per keystroke in the discount field. Should cache product data in the cart map.

**BUG-7 — `editProduct` sets `pf-submit` textContent but loses the SVG icon**  
`document.getElementById("pf-submit").textContent = "Update product"` wipes the `<svg>` icon inside the button. Should set only the text node, not `textContent`.

**BUG-8 — `resetProductForm` does not reset the category select**  
After editing a product, `resetProductForm` clears text fields but does not reset `pf-category` to the first option.

**BUG-9 — `renderAll` runs 10 async operations in parallel including `renderReports`**  
`renderReports` calls `parseRange()` which reads DOM elements. If those elements are not yet rendered (race condition on first load), the date range defaults may not be set correctly.

**BUG-10 — Theme is applied in `wireEvents` but `wireEvents` runs after DOM is ready**  
The theme `applyTheme` call is inside `wireEvents()`. There is a brief flash of the default dark theme before the saved light theme is applied. Should apply theme before any rendering.

**BUG-11 — `renderPosProductList` is not debounced**  
Every keystroke in the search field triggers a full `db.products.toArray()` + DOM rebuild. On a large catalog this will feel sluggish. Needs a debounce (~150ms).

**BUG-12 — `confirm()` still used in `deleteProduct`**  
Noted above (BUG-1) but worth flagging separately: this is a blocking native dialog that freezes the Electron window.

**GAP-1 — No `barcode` field on product model**  
The barcode scanner handler in `wireKeyboard` tries `p.barcode` but the product form has no barcode input field and `initDefaults` seeds products without a `barcode` property. Scanner can only match by SKU.

**GAP-2 — Category management is read-only**  
`settings.categories` is seeded with defaults and never modified through the UI. There is no way to add, rename, or delete categories. The `pf-category` select is populated from this static list.

**GAP-3 — `renderAll` does not update the status bar**  
`renderStatusBar()` is called after `renderAll()` in the bootstrap, but `renderAll` itself does not call it. Navigating between panels does not refresh the status bar.

**GAP-4 — Adjustment history is stored but never displayed**  
The `adjustments` table is written to correctly, but there is no UI to view the adjustment log. The Stock Alerts panel only shows the adjustment form, not the history.

**GAP-5 — Returns panel shows `confirm()` modal**  
Noted as BUG-2. Additionally, after a return is processed the results area shows a plain `<p>` — there is no success state with the refund amount prominently displayed.

**GAP-6 — `renderPoHistory` shows `num` cells without `class="num"`**  
The Lines and Total cost columns in the PO history table are not right-aligned — the `td` elements do not have `class="num"` applied.

**GAP-7 — Reports "Recent sales" table is capped at 50 rows with no pagination**  
`sales.slice(0, 50)` — no indication to the user that older sales are hidden, no way to see them.

**GAP-8 — No sale detail view**  
Clicking a row in the Recent Sales table does nothing. There is no way to see the line items of a past sale without going to Returns.

**GAP-9 — `renderReturnResults` uses a plain `<table>` not `data-table`**  
The return results card renders a table without `class="data-table"`, so it gets none of the custom table styles (striped rows, sticky header, icon buttons).

**GAP-10 — `editProduct` calls `showNav("products")` but does not expand the collapsed form**  
If the product form card is collapsed when Edit is clicked, the form is scrolled to but remains hidden.

**GAP-11 — No confirmation or success feedback after saving a product**  
The form resets silently. A toast should confirm "Product saved" or "Product updated".

**GAP-12 — `renderAll` calls `renderSuppliers()` on every full refresh**  
`renderSuppliers` is only needed when the Suppliers panel is visible. Calling it on every `renderAll` (including on POS panel load) is wasted work.

**GAP-13 — No `aria-live` on cart or toast container**  
The toast container has `aria-live="polite"` but the cart lines do not announce changes to screen readers.

**GAP-14 — `store.js` (old file) still exists on disk**  
The original `store.js` is no longer imported but still sits in `js/`. It should be deleted to avoid confusion.

---

## P1 — Must-have for production use

| # | Status | Item |
|---|--------|------|
| P1-1  | [x] | Migrate storage from localStorage to IndexedDB (Dexie.js) |
| P1-2  | [x] | Add `preload.js` with `contextBridge` IPC bridge |
| P1-3  | [x] | Replace `uid()` with `crypto.randomUUID()` |
| P1-4  | [x] | Schema validation on JSON import |
| P1-5  | [x] | Cost price field on product model + gross margin in reports |
| P1-6  | [x] | Barcode scanner support (HID keyboard wedge) |
| P1-7  | [x] | Keyboard shortcuts on POS (F2, Enter, F10, Escape) |
| P1-8  | [x] | Discount support (line-level % or fixed, cart-level) |
| P1-9  | [x] | Return / refund workflow |
| P1-10 | [x] | Sequential invoice numbering (INV-00001…) |
| P1-11 | [x] | Purchase order / stock-in module |
| P1-12 | [x] | Stock adjustment with reason codes + audit log |
| P1-13 | [x] | Supplier–product link |

---

## UI — Overhaul & UX restructuring

| # | Status | Item |
|---|--------|------|
| UI-1 | [x] | New design system: tighter spacing, stronger visual hierarchy |
| UI-2 | [x] | POS: product cards with stock pill, full-height layout |
| UI-3 | [x] | Cart: qty stepper (−/+), remove button per line |
| UI-4 | [x] | Toast notifications replacing `alert()` |
| UI-5 | [x] | Collapsible form sections |
| UI-6 | [x] | Sidebar status bar (today's sales + revenue) |
| UI-7 | [x] | Page headers with SVG icon + description on every panel |
| UI-8 | [x] | Responsive POS layout |
| UI-9 | [x] | SVG icon system (inline sprite, replaces emoji) |
| UI-10 | [x] | Custom data-table: sticky header, striped rows, icon action buttons |
| UI-11 | [x] | Light / dark theme toggle, persisted in localStorage |

---

## BUG — Known defects to fix

| # | Status | Defect | Impact |
|---|--------|--------|--------|
| BUG-1  | [x] | `deleteProduct` uses blocking `confirm()` dialog | Replaced with `confirmModal()` |
| BUG-2  | [x] | `processReturn` uses blocking `confirm()` dialog | Replaced with `confirmModal()` |
| BUG-3  | [x] | PO line index corruption on removal (`poLines.splice` + captured `idx`) | Rewritten to read lines from DOM directly |
| BUG-4  | [x] | `renderStatusBar` does full `sales.toArray()` scan | Uses `where("createdAtDate").equals()` |
| BUG-5  | [x] | `renderReports` does full `sales.toArray()` scan | Uses `where("createdAtDate").between()` |
| BUG-6  | [x] | Cart subtotal fetches DB on every render | Reads from `cartCache` Map |
| BUG-7  | [x] | `editProduct` wipes SVG icon via `textContent` assignment | Sets only the text node |
| BUG-8  | [x] | `resetProductForm` does not reset category select | Sets `selectedIndex = 0` |
| BUG-9  | [x] | Theme flash on startup — `applyTheme` runs after first render | IIFE applies theme before any render |
| BUG-10 | [x] | `renderPosProductList` not debounced | 150ms debounce on input event |
| BUG-11 | [x] | `editProduct` does not expand collapsed product form card | Removes `collapsed` class before scroll |
| BUG-12 | [x] | `findSalesForReturn` does full `sales.toArray()` scan | Uses `invoiceNumber` and `createdAtDate` indexes |
| BUG-13 | [x] | IPC `save-file`/`read-file` accept arbitrary paths from renderer | Only paths returned from dialog handlers are allowed |
| BUG-14 | [x] | Reports sales list silently capped at 50 | Shows "50 of N — narrow date range" row when truncated |

---

## P2 — High value, implement after bugs are fixed

| # | Status | Item | Notes |
|---|--------|------|-------|
| P2-1  | [x] | Category management UI (add / rename / delete) | Add/delete categories in Settings → Product categories |
| P2-2  | [x] | Barcode field on product model + input in product form | `barcode` field on model, `pf-barcode` input in form |
| P2-3  | [x] | Adjustment history view on Stock Alerts panel | `renderAdjHistory()` renders on Stock tab nav |
| P2-4  | [x] | Sale detail view (click row in reports → see line items) | `showSaleDetail()` modal opens on row click |
| P2-5  | [x] | Void / cancel sale with reason (marks voided, reverses stock) | "Void sale" button in sale detail modal |
| P2-6  | [x] | Product save / update success toast | "Product saved." / "Product updated." toast on submit |
| P2-7  | [x] | Reports pagination or "load more" for sales list | "Showing 50 of N — narrow date range" footer row |
| P2-8  | [x] | Pre-set date range buttons (Today / This week / This month / Last month) | Button group in Reports page header |
| P2-9  | [ ] | Customer module (name, phone, optional credit limit) | Required for credit sales — deferred |
| P2-10 | [ ] | Credit sales / accounts receivable | Depends on P2-9 — deferred |
| P2-11 | [ ] | Thermal receipt printer (ESC/POS via IPC + node-thermal-printer) | Requires npm package — deferred |
| P2-12 | [x] | Bulk product import via CSV | "Import CSV" button on Products panel; cols: SKU, Name, Category, SellPrice, CostPrice, Qty, ReorderLevel, Barcode |
| P2-13 | [x] | Export reports to CSV | "Export CSV" button in Reports; uses active date range |
| P2-14 | [x] | Low-stock reorder report grouped by supplier | Collapsible card on Stock Alerts panel |
| P2-15 | [x] | Receipt customisation (address, logo, footer) | `receiptAddress` / `receiptFooter` in Settings |
| P2-16 | [x] | Auto-backup on startup to configured folder | Settings → Auto-backup; runs silently on each launch |
| P2-17 | [x] | Custom expense categories | Settings → Expense categories; dynamic `<select>` |

---

## P3 — Important but deferrable

| # | Status | Item | Notes |
|---|--------|------|-------|
| P3-1 | [ ] | Full audit log UI (view all mutations: edits, adjustments, voids) | Adjustments shown; voids shown in Reports; edit log not yet captured |
| P3-2 | [x] | Product image support (thumbnail in POS list) | Done during audit remediation — `pf-image` upload (data URL ≤256 KB) + thumbnails in POS/catalog/cart |
| P3-3 | [ ] | Multi-currency support (secondary currency + exchange rate per sale) | Deferred |
| P3-4 | [x] | Unit tests (Vitest) | `tests/logic.test.mjs` + `tests/db.test.mjs` — money math, invoice sequencing, import gates; `npm test` |
| P3-5 | [x] | Error boundary — catch render errors, show friendly panel | Nav click handler wrapped in try/catch with toast on failure |
| P3-6 | [x] | Accessibility: `aria-live` on cart, keyboard nav on product list | `aria-live` on `#cart-lines` and sidebar status bar |
| P3-7 | [x] | Delete `js/store.js` (old localStorage file, no longer imported) | File deleted |
| P3-8 | [ ] | Multi-branch sync layer | Deferred — not needed for single-PC |

---

## Technical debt

| # | Status | Item |
|---|--------|------|
| TD-1 | [~] | `renderAll` lazy — only renders POS + catalog + stock; all other panels lazy on nav | **Partially true:** panels re-render lazily on tab switch, but `renderAll` still renders every panel eagerly at login (acceptable at current scale) |
| TD-2 | [x] | Date-indexed queries in `renderReports`, `renderStatusBar`, `findSalesForReturn` |
| TD-3 | [x] | Cart persisted to `localStorage` — survives crashes; restored on next launch |
| TD-4 | [ ] | No loading states — async DB calls render nothing while in-flight |
| TD-5 | [x] | `poLines` removed — PO submit reads lines directly from DOM |
| TD-6 | [x] | `loadSettings()` called after every `setSetting` in category/expense-category managers |
| TD-7 | [x] | CSP set via `webRequest.onHeadersReceived` in `main.cjs` |
