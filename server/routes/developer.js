// server/routes/developer.js — developer-only diagnostics/support routes.
// Everything here is gated by requireDeveloper (stricter than requireAdmin,
// which a business admin also passes) — a business admin must never reach
// these, even though they can reach the (now developer-accessible-too)
// settings/reports/backup routes via requireAdmin.
import express from "express";
import fs from "node:fs";
import { requireDeveloper } from "../middleware/requireDeveloper.js";
import { getRecentErrors } from "../lib/error-log.js";

export function createDeveloperRouter({ db, requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);
  router.use(requireDeveloper);

  router.get("/diagnostics", (req, res) => {
    let dbSizeBytes = null;
    try {
      if (db.name && db.name !== ":memory:") dbSizeBytes = fs.statSync(db.name).size;
    } catch { /* file not found / unreadable — leave null */ }

    const counts = {};
    for (const table of ["products", "sales", "users", "customers"]) {
      counts[table] = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    }

    res.json({
      uptimeSeconds: process.uptime(),
      nodeVersion: process.version,
      memory: process.memoryUsage(),
      dbSizeBytes,
      counts,
    });
  });

  router.get("/logs", (req, res) => {
    res.json(getRecentErrors());
  });

  // Relies on the same run-server.bat watchdog that already auto-restarts a
  // crashed process (see the "Operational note" in project memory) — this
  // just triggers that same recovery path on demand instead of waiting for a
  // real crash.
  router.post("/restart", (req, res) => {
    res.json({ ok: true, message: "Restarting — the server will be back in a few seconds." });
    setTimeout(() => process.exit(0), 250);
  });

  return router;
}
