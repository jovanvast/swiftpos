// server/index.js — Swift POS server entry point. Express (REST) + ws
// (WebSocket) on one HTTP port, backed by a single SQLite database.
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

import { openDatabase } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { createRequireAuth } from "./middleware/requireAuth.js";
import { attachWebSocketServer } from "./ws/broadcast.js";

import { createAuthRouter } from "./routes/auth.js";
import { createProductsRouter } from "./routes/products.js";
import { createSuppliersRouter } from "./routes/suppliers.js";
import { createCustomersRouter } from "./routes/customers.js";
import { createExpensesRouter } from "./routes/expenses.js";
import { createAdjustmentsRouter } from "./routes/adjustments.js";
import { createPurchaseOrdersRouter } from "./routes/purchaseOrders.js";
import { createSalesRouter } from "./routes/sales.js";
import { createDiscountRulesRouter } from "./routes/discountRules.js";
import { createSettingsRouter } from "./routes/settings.js";
import { createReportsRouter } from "./routes/reports.js";
import { createShiftsRouter } from "./routes/shifts.js";
import { createPaymentsRouter } from "./routes/payments.js";

export function createServer({ dbPath } = {}) {
  const db = openDatabase(dbPath);
  migrate(db);

  const app = express();
  // Clients are Electron renderers loaded from file:// (or another origin
  // entirely, on another terminal), so every request here is cross-origin —
  // there's no single legitimate Origin to allowlist. Scoped to a trusted
  // shop LAN, same threat model as the WebSocket handshake's token check.
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });
  app.use(express.json({ limit: "5mb" })); // product/logo images are inline data URLs

  const httpServer = http.createServer(app);
  const { broadcast } = attachWebSocketServer(httpServer, db);
  const requireAuth = createRequireAuth(db);
  const deps = { db, requireAuth, broadcast };

  app.use("/api/auth", createAuthRouter(deps));
  app.use("/api/products", createProductsRouter(deps));
  app.use("/api/suppliers", createSuppliersRouter(deps));
  app.use("/api/customers", createCustomersRouter(deps));
  app.use("/api/expenses", createExpensesRouter(deps));
  app.use("/api/adjustments", createAdjustmentsRouter(deps));
  app.use("/api/purchase-orders", createPurchaseOrdersRouter(deps));
  app.use("/api/sales", createSalesRouter(deps));
  app.use("/api/discount-rules", createDiscountRulesRouter(deps));
  app.use("/api/settings", createSettingsRouter(deps));
  app.use("/api/reports", createReportsRouter(deps));
  app.use("/api/shifts", createShiftsRouter(deps));
  app.use("/api/payments", createPaymentsRouter(deps));

  app.get("/api/health", (req, res) => res.json({ ok: true }));

  // Centralized error handler — anything a route handler throws (or an async
  // handler rejects with, which Express 5 forwards here automatically) lands
  // as structured JSON instead of Express's default HTML error page.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).json({ error: err.message || "Internal server error." });
  });

  return { app, httpServer, db };
}

// Only actually start listening when run directly (`node server/index.js`),
// not when imported by tests.
const isMain = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isMain) {
  const port = Number(process.env.SWIFTPOS_PORT) || 4000;
  const { httpServer } = createServer();
  httpServer.listen(port, () => {
    // eslint-disable-next-line no-console -- startup confirmation is the one useful log here
    console.log(`Swift POS server listening on http://0.0.0.0:${port} (REST /api, WebSocket /ws)`);
  });
}
