# Vast POS

Point-of-sale for spare-parts retail. An Electron client (or any modern browser) talks over HTTP + WebSocket to a small local server — Node/Express + SQLite — that runs on one machine on your shop's network. Every terminal that connects to that server sees the same catalog, stock, sales, customers and cash-drawer state, updated live.

**Deployment model: online-only.** The server is not optional and not a cloud service — it's one PC on your own LAN that must stay powered on and reachable for every device that sells. There is no offline mode: if a terminal loses its connection to the server, checkout is paused on that terminal until it reconnects (a banner says so). This was a deliberate tradeoff for real-time multi-terminal sync — see `IMPLEMENTATION_BACKLOG.md` (T-100) for the reasoning. Practically, this means:

- Pick one always-on machine on your shop's network to run the server (a spare PC, or the same PC as one of the tills).
- Keep that machine powered on and awake (disable sleep) for the whole time the shop is selling.
- Every other till connects to that machine's LAN IP (e.g. `http://192.168.1.10:4000`); the server machine itself uses `http://localhost:4000`.

## For end users

### Download

Download the latest release for your platform:

| Platform | Format | Notes |
|----------|--------|-------|
| **Windows** | `.exe` installer (NSIS) | Installs to `%LOCALAPPDATA%\Vast POS`, adds Start Menu + Desktop shortcut |
| **Windows** | `.exe` portable | Zero-install — run anywhere |
| **macOS** | `.dmg` | Drag to Applications. Intel + Apple Silicon supported |
| **Linux** | `.AppImage` | `chmod +x` then run. No installation needed |

### First launch

1. **Start the server** on one machine: `npm run server` from the project folder (or `node server/index.js`). It listens on port 4000 by default (override with the `SWIFTPOS_PORT` env var).
2. Open the app on each till. The first screen asks for the server's address — use `http://localhost:4000` on the server machine itself, or `http://<server-LAN-IP>:4000` on every other till.
3. The first terminal to connect to a fresh server sees a setup wizard: create the administrator login yourself (password min 8 chars) — nothing is auto-provisioned — then set your shop name, currency and tax rate. Every terminal after that just gets a normal sign-in screen, since the server already has an account.
4. Staff accounts can be added in Settings → Users. Staff can sell, process returns, apply discounts, adjust stock, and record customer payments; reports, settings and account management are admin-only.
5. Before selling, start a cash-drawer shift (the "Start shift" button in the sidebar) — cash sales are blocked until one is open. The catalog starts empty by design: load sample products via the onboarding wizard's demo-data option, or add your own / import CSV (SKU, Name, Category, SellPrice, CostPrice, Qty, ReorderLevel, Barcode).

### Data & backups

All business data lives in one SQLite database on the server machine:

| Platform (server machine) | Data location |
|----------|---------------|
| Default | `server/data/swiftpos.db` (relative to the project/install folder) |
| Override | Set the `SWIFTPOS_DB_PATH` environment variable to any path |

Backups are JSON files produced by Settings → Export backup (or the daily auto-backup folder, on the machine running the Electron client). Import offers **merge** (add/update) or **replace** (wipe & restore; users/passwords are always kept and never leave the server). Back up the server machine specifically — a till's local settings are not the source of truth.

Auto-backup keeps a rolling window of the last 7 dated files.

### Keyboard shortcuts (POS)

- `F2` focus search · `Enter` add top result · `F10` checkout · `Esc` clear cart
- Barcode scanners that type-and-Enter work out of the box.

## For developers

### Requirements

- Node.js 20.12+ (`better-sqlite3` requires a native build; the version in `engines` is the one CI tests against) and npm

### Run from a clean clone

```bash
npm install
npm run server   # starts the local server (REST + WebSocket) on :4000
npm start        # in a second terminal — launches the Electron client
```

### Scripts

| Command | What it does |
|---------|--------------|
| `npm run server` | Start the server (REST `/api` + WebSocket `/ws`) on `SWIFTPOS_PORT` (default 4000) |
| `npm run server:dev` | Same, restarting on file changes (`node --watch`) |
| `npm start` | Run the Electron client in development mode |
| `npm test` | Vitest suites — client logic (`tests/`) and server HTTP tests (`tests/server/`) |
| `npm run test:e2e` | Playwright E2E — drives the real Electron app through onboarding, shift, checkout, adjustment, stock-in, return, and reports (`tests/e2e/`). Not wired into CI — see note below. |
| `npm run lint` | ESLint over all JS/CJS/MJS files |
| `npm run dist` | Build all platform installers via electron-builder |
| `npm run dist:win` | Build Windows only (NSIS installer + portable) |
| `npm run dist:mac` | Build macOS only (DMG) |
| `npm run dist:linux` | Build Linux only (AppImage) |

### Build prerequisites

| Platform | What you need |
|----------|---------------|
| Windows | Windows OS (or CI) — no extra tools |
| macOS | macOS with Xcode Command Line Tools |
| Linux | `fakeroot`, `dpkg`, `rpm` (for deb/rpm), `libarchive-tools` (for AppImage) — or build in CI |

### Project layout

```
main.cjs              Electron main process (window, IPC, error log, backups)
preload.js            contextBridge IPC surface (no Node in renderer)
index.html            single-page UI + SVG icon sprite
js/                   Electron client (ESM, browser-compatible)
├── app.js            Orchestrator — auth, catalog, suppliers, events, bootstrap
├── api-client.js     HTTP client for the server (REST) + session/token storage
├── ws-client.js       WebSocket client — auth handshake, live event dispatch
├── state.js          Shared mutable state + settings/cart persistence
├── auth-utils.js     requireAdmin guard
├── ui-utils.js       Toast, modals, esc(), pagination, image helpers
├── constants.js      Named constants for magic numbers
├── auth.js           Session/login helpers (talks to the server for real auth)
├── logic.js          Pure money/business rules (unit-tested)
├── charts.js         Dependency-free SVG charts
└── panels/
    ├── checkout.js   POS product grid, cart, checkout, receipt, CSV
    ├── returns.js    Return search, results, processing
    ├── reports.js    Date range, KPIs, charts, tables, sale detail, void, sales-by-cashier
    ├── settings.js   Settings, user mgmt, categories, logo, backup, rules
    ├── stock.js      Stock alerts, adjustments, purchase orders
    ├── customers.js  Customer directory, credit sales, payment/sale history
    ├── shift.js      Cash-drawer shift open/close + expected-vs-counted reconciliation
    └── onboarding.js First-run setup wizard
server/                Local server — Express (REST) + ws (WebSocket) + SQLite
├── index.js          Entry point, CORS, router wiring, error handler
├── db/                connection.js (better-sqlite3), migrate.js, schema.sql
├── ws/broadcast.js    WebSocket auth handshake + event broadcast
├── middleware/        requireAuth (Bearer token), requireAdmin
├── lib/               invoiceNumber.js (atomic, gap-free allocation), sessions.js
└── routes/            auth, products, suppliers, customers, expenses, adjustments,
                        purchaseOrders, sales, discountRules, settings, reports,
                        payments (mobile money), shifts
shared/logic.js        Business rules + backup-import validators shared by client & server
css/pos.css            Design system
tests/                 Vitest suites — client logic (root) and server HTTP tests (server/)
```

### Architecture notes

- The server is the source of truth: it recomputes prices, discounts, tax and totals from its own database rather than trusting client-sent amounts, and enforces stock levels atomically per sale.
- Invoice numbers are allocated atomically with each sale/return transaction and never reset or rewind (gap-free).
- Sales store the tax rate used at sale time; refunds recompute at the original rate.
- Returns are tracked per line (`returnedQty`) so partial returns are safe.
- A customer's credit balance and a shift's expected cash are always *derived* from sales/payments rows on read, never cached — see the comments on the `customers`/`customer_payments`/`shifts` tables in `server/db/schema.sql`.
- Real-time sync: every mutation broadcasts a WebSocket event (`sale.completed`, `stock.updated`, `customer.payment`, etc.) so every connected terminal updates live, without polling.
- No offline mode: a terminal that loses its connection blocks checkout until reconnected (see the deployment note at the top of this file).
- Error logging: platform-specific error log, rotated at 256 KB.
- Panel modules use a mediator pattern — each receives only the cross-panel callbacks it needs, avoiding circular imports.

## License

Proprietary. See [LICENSE](LICENSE) for details.
