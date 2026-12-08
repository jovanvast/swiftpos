// server/routes/adjustments.js — mirrors app.js's adj-form submit handler
// (lines ~890-914) exactly: guard newQty>=0, update product, insert row.
import express from "express";
import crypto from "node:crypto";
import { requireAdmin } from "../middleware/requireAdmin.js";

function rowToAdjustment(row) {
  return {
    id: row.id, productId: row.product_id, delta: row.delta,
    oldQty: row.old_qty, newQty: row.new_qty, reason: row.reason,
    note: row.note || "", createdAt: row.created_at,
  };
}

export function createAdjustmentsRouter({ db, requireAuth, broadcast }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/", (req, res) => {
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 50));
    const rows = db.prepare("SELECT * FROM adjustments ORDER BY created_at DESC LIMIT ?").all(limit);
    res.json(rows.map(rowToAdjustment));
  });

  router.post("/", requireAdmin, (req, res) => {
    const body = req.body || {};
    const productId = body.productId;
    const delta = Math.floor(Number(body.delta));
    if (!productId || !delta) return res.status(400).json({ error: "Product and a non-zero adjustment are required." });

    const p = db.prepare("SELECT * FROM products WHERE id = ?").get(productId);
    if (!p) return res.status(404).json({ error: "Product not found." });
    const newQty = p.quantity + delta;
    if (newQty < 0) return res.status(400).json({ error: "Quantity cannot go below 0." });

    const adjustment = {
      id: crypto.randomUUID(), product_id: productId, delta,
      old_qty: p.quantity, new_qty: newQty,
      reason: body.reason || "", note: String(body.note || "").trim(),
      created_at: new Date().toISOString(), created_by_user_id: req.user.id,
    };
    db.transaction(() => {
      db.prepare("UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?")
        .run(newQty, adjustment.created_at, productId);
      db.prepare(
        "INSERT INTO adjustments (id, product_id, delta, old_qty, new_qty, reason, note, created_at, created_by_user_id) " +
        "VALUES (@id, @product_id, @delta, @old_qty, @new_qty, @reason, @note, @created_at, @created_by_user_id)"
      ).run(adjustment);
    })();

    const out = rowToAdjustment(db.prepare("SELECT * FROM adjustments WHERE id = ?").get(adjustment.id));
    broadcast("adjustment.created", { adjustment: out });
    broadcast("stock.updated", { products: [{ productId, quantity: newQty }] });
    res.status(201).json(out);
  });

  return router;
}
