// server/routes/shifts.js — cash-drawer shift open/close + X/Z reconciliation
// (T-090/T-091). Expected cash is derived from cash sales/returns recorded by
// this user during the shift window, never stored, same "derive from indexed
// rows" reasoning as customers.js's balance.
import express from "express";
import crypto from "node:crypto";

function rowToShift(row) {
  return {
    id: row.id,
    userId: row.user_id,
    openedAt: row.opened_at,
    openingFloat: row.opening_float,
    closedAt: row.closed_at,
    closingCounted: row.closing_counted,
    notes: row.notes || "",
  };
}

function computeExpectedCash(db, shiftRow) {
  const endTime = shiftRow.closed_at || new Date().toISOString();
  const { t } = db.prepare(
    `SELECT COALESCE(SUM(total), 0) AS t FROM sales
     WHERE created_by_user_id = ? AND payment_method = 'cash' AND status IN ('completed', 'return')
       AND created_at >= ? AND created_at <= ?`
  ).get(shiftRow.user_id, shiftRow.opened_at, endTime);
  return shiftRow.opening_float + t;
}

export function createShiftsRouter({ db, requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);

  // The current user's open shift, or null — the client polls/reads this to
  // decide whether to gate cash checkout and what the sidebar button shows.
  router.get("/current", (req, res) => {
    const row = db.prepare("SELECT * FROM shifts WHERE user_id = ? AND closed_at IS NULL").get(req.user.id);
    res.json(row ? rowToShift(row) : null);
  });

  router.get("/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM shifts WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Shift not found." });
    if (row.user_id !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "You can only view your own shifts." });
    }
    const expectedCash = computeExpectedCash(db, row);
    res.json({
      ...rowToShift(row),
      expectedCash,
      variance: row.closing_counted != null ? row.closing_counted - expectedCash : null,
    });
  });

  router.post("/", (req, res) => {
    const existing = db.prepare("SELECT id FROM shifts WHERE user_id = ? AND closed_at IS NULL").get(req.user.id);
    if (existing) return res.status(400).json({ error: "You already have an open shift." });
    const openingFloat = Number(req.body?.openingFloat) >= 0 ? Number(req.body.openingFloat) : 0;
    const shift = {
      id: crypto.randomUUID(), user_id: req.user.id, opened_at: new Date().toISOString(),
      opening_float: openingFloat, closed_at: null, closing_counted: null, notes: "",
    };
    db.prepare(
      "INSERT INTO shifts (id, user_id, opened_at, opening_float, closed_at, closing_counted, notes) " +
      "VALUES (@id, @user_id, @opened_at, @opening_float, @closed_at, @closing_counted, @notes)"
    ).run(shift);
    res.status(201).json(rowToShift(db.prepare("SELECT * FROM shifts WHERE id = ?").get(shift.id)));
  });

  router.post("/:id/close", (req, res) => {
    const row = db.prepare("SELECT * FROM shifts WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Shift not found." });
    if (row.user_id !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({ error: "You can only close your own shift." });
    }
    if (row.closed_at) return res.status(400).json({ error: "This shift is already closed." });
    const closingCounted = Number(req.body?.closingCounted);
    if (!Number.isFinite(closingCounted) || closingCounted < 0) {
      return res.status(400).json({ error: "Enter the counted cash amount." });
    }
    const closedAt = new Date().toISOString();
    const notes = String(req.body?.notes || "").trim();
    db.prepare("UPDATE shifts SET closed_at=?, closing_counted=?, notes=? WHERE id=?")
      .run(closedAt, closingCounted, notes, row.id);
    const updated = db.prepare("SELECT * FROM shifts WHERE id = ?").get(row.id);
    const expectedCash = computeExpectedCash(db, updated);
    res.json({ ...rowToShift(updated), expectedCash, variance: closingCounted - expectedCash });
  });

  return router;
}
