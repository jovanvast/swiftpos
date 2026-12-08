import express from "express";
import crypto from "node:crypto";
import {
  calculateExpectedCash, cashShiftCanManage, cashShiftResponse,
  normalizeRegisterId,
} from "../lib/cash-shifts.js";

export function createCashShiftsRouter({ db, requireAuth, broadcast }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/active", (req, res) => {
    let registerId;
    try { registerId = normalizeRegisterId(req.query.registerId); }
    catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    const shift = db.prepare(
      "SELECT * FROM cash_shifts WHERE register_id = ? AND closed_at IS NULL"
    ).get(registerId);
    res.json(cashShiftResponse(db, shift, req.user));
  });

  router.post("/", (req, res) => {
    let registerId;
    try { registerId = normalizeRegisterId(req.body?.registerId); }
    catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    const openingFloat = Number(req.body?.openingFloat);
    if (!Number.isFinite(openingFloat) || openingFloat < 0) {
      return res.status(400).json({ error: "Opening cash must be zero or more." });
    }

    const openedAt = new Date().toISOString();
    const shift = {
      id: crypto.randomUUID(), register_id: registerId, user_id: req.user.id,
      opening_float: openingFloat, opened_at: openedAt,
    };
    try {
      db.prepare(
        "INSERT INTO cash_shifts (id, register_id, user_id, opening_float, opened_at) VALUES (@id, @register_id, @user_id, @opening_float, @opened_at)"
      ).run(shift);
    } catch (err) {
      if (String(err.code) === "SQLITE_CONSTRAINT_UNIQUE") {
        return res.status(409).json({ error: "This register already has an open cash shift." });
      }
      throw err;
    }
    const out = cashShiftResponse(db, db.prepare("SELECT * FROM cash_shifts WHERE id = ?").get(shift.id), req.user);
    broadcast("cashShift.updated", { registerId, shift: out });
    res.status(201).json(out);
  });

  router.post("/:id/movements", (req, res) => {
    const direction = String(req.body?.direction || "").trim();
    const amount = Number(req.body?.amount);
    const note = String(req.body?.note || "").trim().slice(0, 200);
    const shift = db.prepare("SELECT * FROM cash_shifts WHERE id = ? AND closed_at IS NULL").get(req.params.id);
    if (!shift) return res.status(404).json({ error: "Open cash shift not found." });
    if (!cashShiftCanManage(shift, req.user)) return res.status(403).json({ error: "You cannot manage this cash shift." });
    if (direction !== "in" && direction !== "out") return res.status(400).json({ error: "Choose cash in or cash out." });
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Amount must be greater than zero." });
    if (!note) return res.status(400).json({ error: "Enter a reason for this cash movement." });

    db.prepare(
      "INSERT INTO cash_drawer_movements (id, shift_id, user_id, direction, amount, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(crypto.randomUUID(), shift.id, req.user.id, direction, amount, note, new Date().toISOString());
    const out = cashShiftResponse(db, shift, req.user);
    broadcast("cashShift.updated", { registerId: shift.register_id, shift: out });
    res.status(201).json(out);
  });

  router.post("/:id/close", (req, res) => {
    const countedCash = Number(req.body?.countedCash);
    if (!Number.isFinite(countedCash) || countedCash < 0) {
      return res.status(400).json({ error: "Counted cash must be zero or more." });
    }
    const shift = db.prepare("SELECT * FROM cash_shifts WHERE id = ? AND closed_at IS NULL").get(req.params.id);
    if (!shift) return res.status(404).json({ error: "Open cash shift not found." });
    if (!cashShiftCanManage(shift, req.user)) return res.status(403).json({ error: "You cannot close this cash shift." });

    const closedAt = new Date().toISOString();
    try {
      db.transaction(() => {
        const current = db.prepare("SELECT * FROM cash_shifts WHERE id = ? AND closed_at IS NULL").get(shift.id);
        if (!current) throw Object.assign(new Error("This cash shift has already been closed."), { status: 409 });
        const expected = calculateExpectedCash(db, current);
        db.prepare(
          "UPDATE cash_shifts SET closed_at = ?, counted_cash = ?, expected_cash = ?, variance = ?, closed_by_user_id = ? WHERE id = ?"
        ).run(closedAt, countedCash, expected, Number((countedCash - expected).toFixed(2)), req.user.id, shift.id);
      })();
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message || "Could not close cash shift." });
    }

    const closed = db.prepare("SELECT * FROM cash_shifts WHERE id = ?").get(shift.id);
    const out = cashShiftResponse(db, closed, req.user);
    broadcast("cashShift.updated", { registerId: shift.register_id, shift: null });
    res.json(out);
  });


  return router;
}
