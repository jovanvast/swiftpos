# Vast POS — Code Review & Analysis Report

> **⚠ Historical document (T-011 truth pass, Aug 2026).** This review was written
> **2026-05-12, before the IndexedDB/Dexie migration and before the security audit
> remediation.** It no longer describes the current app:
>
> - Storage is now **IndexedDB via Dexie** (schema v5) — the localStorage quota
>   problem in §3.1 is resolved.
> - `preload.js` with a named `contextBridge` IPC surface exists (§3.2 resolved).
> - Import validation, `crypto.randomUUID()`, cost price / margin, purchase orders,
>   discounts, returns, sequential invoice numbers (`INV-00001…`) and supplier links
>   are all implemented (§3.3–3.13 resolved).
> - Correction: the renderer runs with **`sandbox: false`** (required so the preload
>   script can use `require`); `contextIsolation: true` and `nodeIntegration: false`
>   hold. The claim below that the renderer "is correctly sandboxed" was wrong.
> - A dedicated code audit (see `CODEBASE_AUDIT_REPORT.md`) found further issues;
>   all Critical/High/Medium findings were fixed across Sprints 0–4 tracked in
>   `IMPLEMENTATION_BACKLOG.md`.
>
> Read `README.md` for current setup instructions and `BACKLOG.md` /
> `IMPLEMENTATION_BACKLOG.md` for feature status.

**Date:** 2026-05-12  
**Scope:** Single-PC offline Electron app for a spare-parts shop  
**Stack:** Electron 31, vanilla JS (ES modules), localStorage, no build step

---

## 1. What the App Does Today

| Module | Status |
|--------|--------|
| Checkout / cart | ✅ Working |
| Product catalog (CRUD) | ✅ Working |
| Stock alerts | ✅ Working |
| Supplier directory | ✅ Working (basic) |
| Daily expenses | ✅ Working |
| Sales reports (date range) | ✅ Working |
| Settings (shop name, currency, tax) | ✅ Working |
| JSON export / import backup | ✅ Working |
| Receipt print (browser print) | ✅ Working |

---

## 2. What's Done Well

- **Clean, readable vanilla JS** — no framework overhead, easy to maintain.
- **Solid CSS design system** — CSS variables, dark theme, responsive breakpoints.
- **XSS prevention** — `escapeHtml()` applied consistently on all user-supplied content.
- **Electron security** — `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Correct defaults.
- **Single-instance lock** — prevents two windows opening simultaneously.
- **`Intl.NumberFormat`** for currency — correct internationalisation approach.
- **Graceful state merge on load** — handles missing keys, legacy storage key migration.

---

## 3. Critical Problems

### 3.1 localStorage is the wrong storage engine

localStorage has a **5–10 MB quota** per origin. A shop with 500 products, 3 000 sales/year, and daily expenses will hit this within 6–12 months. When `JSON.stringify(state)` exceeds the quota, `localStorage.setItem` throws a `QuotaExceededError` that is **not caught** — the save silently fails and the user loses data without any warning.

**Fix:** Migrate to IndexedDB via Dexie.js. No size limit, async, indexed queries.

### 3.2 No preload / IPC bridge

`contextIsolation: true` + `sandbox: true` + no `preload` script means the renderer is a pure browser page with zero access to Node.js APIs. This blocks:
- Native file save/open dialogs
- Thermal receipt printer access
- Auto-backup to disk
- Any future SQLite integration

**Fix:** Add `preload.js` with `contextBridge.exposeInMainWorld`.

### 3.3 No data validation on import

`importJson` does `JSON.parse` then blindly spreads arrays into state. A corrupt or hand-edited backup file can inject malformed records (negative prices, missing IDs, wrong types) that break rendering silently.

**Fix:** Validate each record's shape and types before merging. Reject individual bad records, not the whole file.

### 3.4 `uid()` is not collision-safe

```js
`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`
```

Under rapid successive calls (bulk import, fast clicking), `Date.now()` can repeat within the same millisecond. Two records can get the same ID, causing silent data corruption.

**Fix:** `crypto.randomUUID()` — available in Electron's renderer and Node.js 14.17+.

### 3.5 No cost price / margin tracking

The product model has `unitPrice` (selling price) but no `costPrice`. The "Net" figure in reports is `revenue − expenses`, not true gross profit. A shop owner cannot know if individual products are profitable.

**Fix:** Add `costPrice` field to product model. Add gross margin to reports.

### 3.6 No purchase order / stock-in workflow

When stock arrives, the only way to update quantity is to manually edit the product form. There is no record of: when stock was received, from which supplier, at what cost, or in what quantity. Inventory accuracy degrades immediately.

**Fix:** Purchase order / stock-in module with supplier link and cost recording.

### 3.7 No discount support

There is no way to apply a line-level or cart-level discount. This is a basic daily requirement in any retail environment.

### 3.8 No return / refund workflow

There is no way to reverse a completed sale. The cashier has no legitimate path to handle a return — a common daily event in spare-parts retail.

### 3.9 No sequential invoice numbering

Receipts show the last 8 characters of a random ID. This is not a valid invoice number in any jurisdiction. Tax authorities require sequential, non-repeating invoice numbers.

**Fix:** Persistent `lastInvoiceNumber` counter in settings. Format: `INV-00001`.

### 3.10 Supplier–product link is missing

Suppliers exist as a standalone list with no connection to products. You cannot see which supplier provides which part, or generate a reorder list per supplier.

### 3.11 No stock adjustment audit trail

Manual quantity edits leave no record. There is no way to distinguish a legitimate count correction from theft or data entry error.

### 3.12 Categories are not manageable

The category list is a static array. Users cannot add, rename, or delete categories from the UI.

### 3.13 No keyboard / barcode scanner optimisation

Cashiers need to operate the POS quickly. There is no barcode scanner input handling, no keyboard shortcut to complete a sale. This makes the app slow for any volume above a few transactions per hour.

---

## 4. Real-World Context (Spare-Parts Retail, 2025–2026)

| Reality | Gap in current app |
|---------|-------------------|
| Barcode scanners are standard hardware | No scanner input handling |
| Mechanics buy on account (credit) | No customer / AR module |
| Stock arrives from multiple suppliers | No PO / stock-in workflow |
| Returns happen daily | No return workflow |
| Tax authorities require sequential invoices | Random ID on receipts |
| Owners track margin per product | No cost price field |
| Theft / shrinkage is a real problem | No stock adjustment audit trail |
| Thermal receipt printers (80mm ESC/POS) | Browser print only |

---

## 5. Architecture Notes

The current architecture (single HTML file + two JS modules + CSS) is appropriate for a single-PC offline app. It does **not** need to be replaced — it needs to be extended correctly:

1. **Storage layer** → Dexie.js (IndexedDB). Keep the same state shape, just change the persistence mechanism.
2. **IPC layer** → `preload.js` + `contextBridge`. Thin bridge, expose only what the renderer needs.
3. **Main process** → `main.cjs` gains IPC handlers for file dialogs and printer.
4. **No framework needed** — the vanilla JS approach is fine at this scale. Adding React/Vue would add complexity without benefit for a single-PC app.

Multi-branch support (future) would require a sync layer (e.g., CouchDB/PouchDB or a REST API). The Dexie migration now makes that path easier later.

---

## 6. Security Notes

- The renderer is correctly sandboxed. Do not relax `contextIsolation` or `sandbox`.
- The `preload.js` bridge must expose **only named, specific operations** — never expose `require`, `fs`, or `ipcRenderer` directly.
- Import validation (item 3.3) also prevents prototype pollution via crafted JSON.

---

## 7. Verdict

The app is a **well-written, clean prototype**. The UI/UX is good. The code is maintainable. It is **not yet production-ready** for a real shop because of the storage limit, missing cost tracking, no stock-in workflow, no returns, and no valid invoice numbering. All of these are fixable without a rewrite. See `BACKLOG.md` for the ordered implementation plan.
