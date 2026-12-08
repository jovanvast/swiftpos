# Vast POS

Offline single-PC point-of-sale for spare-parts retail. Electron + vanilla JS (ES modules), IndexedDB persistence via Dexie — no server, no account, no build step.

## Requirements

- Node.js 18+ and npm
- Windows / macOS / Linux (packaging scripts target Windows)

## Run from a clean clone

```bash
npm install
npm start        # launches the Electron app
```

## Scripts

| Command         | What it does                                  |
|-----------------|-----------------------------------------------|
| `npm start`     | Run the app in development                    |
| `npm test`      | Vitest unit tests (`tests/`)                  |
| `npm run lint`  | ESLint over `js/`                             |
| `npm run dist`  | Build Windows installers/portable via electron-builder |

## First launch

1. The app opens on a login screen. On first run you create the administrator
   login yourself (password min 8 chars) — nothing is auto-provisioned.
   Installs upgraded from an older version that still use the factory
   `admin`/`admin` credential are forced to choose a new password before
   entering the app.
2. Staff accounts can be added in Settings → Users. Staff can sell, process
   returns, apply discounts and adjust stock; everything else is admin-only.
3. The catalog starts empty by design. Load sample products via
   Settings → Demo data, or add your own / import CSV (SKU, Name, Category,
   SellPrice, CostPrice, Qty, ReorderLevel, Barcode).
4. Set your currency code and tax rate in Settings before selling.

## Where your data lives

All business data is in an IndexedDB database (`VastPOS`) inside Electron's
per-user data directory:

- Windows: `%APPDATA%\vast-pos\`

Backups are JSON files produced by Settings → Export backup (or the daily
auto-backup folder). Import offers **merge** (add/update) or **replace**
(wipe & restore; users/passwords are always kept and never leave the device).

Auto-backup keeps a rolling window of the last 7 dated files.

## Keyboard shortcuts (POS)

- `F2` focus search · `Enter` add top result · `F10` checkout · `Esc` clear cart
- Barcode scanners that type-and-Enter work out of the box.

## Project layout

```
main.cjs          Electron main process (windows, IPC, error log, backups)
preload.js        contextBridge IPC surface (no Node in renderer)
index.html        single-page UI + SVG icon sprite
js/db.js          Dexie schema (v5) + invoice allocator + import/export
js/logic.js       pure money/business rules (unit-tested)
js/auth.js        PBKDF2 password auth, roles, forced password change
js/app.js         UI wiring, cart, checkout, returns, reports
js/charts.js      dependency-free SVG charts
css/pos.css       design system
tests/            Vitest suites (logic + db)
```

## Development notes

- Invoice numbers are allocated atomically with each sale/return transaction
  and never reset or rewind (gap-free, C3/M3).
- Sales store the tax rate used at sale time; refunds recompute at the original
  rate (M13).
- Returns are tracked per line (`returnedQty`) so partial returns are safe (H4).
- Error logging: `%APPDATA%\vast-pos\error.log` (rotated at 256 KB).
