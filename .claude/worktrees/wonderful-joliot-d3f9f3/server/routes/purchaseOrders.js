// server/routes/purchaseOrders.js — mirrors app.js's po-form submit handler
// (lines ~920-956): weightedAverageCost per line, updates product cost/qty,
// inserts PO + lines.
import express from "express";
import crypto from "node:crypto";
import { weightedAverageCost } from "../../shared/logic.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

function rowToPo(row, lines) {
  return {
    id: row.id, supplierId: row.supplier_id, date: row.date, ref: row.ref || "",
    status: row.status, createdAt: row.created_at,
    lines: lines.map(l => ({ productId: l.product_id, qty: l.qty, costPrice: l.cost_price })),
  };
}

export function createPurchaseOrdersRouter({ db, requireAuth, broadcast }) {
  const router = express.Router();
  router.use(requireAuth);

  const linesFor = (poId) => db.prepare("SELECT * FROM purchase_order_lines WHERE purchase_order_id = ?").all(poId);

  router.get("/", (req, res) => {
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 20));
    const rows = db.prepare("SELECT * FROM purchase_orders ORDER BY created_at DESC LIMIT ?").all(limit);
    res.json(rows.map(row => rowToPo(row, linesFor(row.id))));
  });

  router.post("/", requireAdmin, (req, res) => {
    const body = req.body || {};
    const lines = (Array.isArray(body.lines) ? body.lines : [])
      .map(l => ({ productId: l.productId, qty: Number(l.qty) || 0, costPrice: Number(l.costPrice) || 0 }))
      .filter(l => l.productId && l.qty > 0);
    if (!body.date || !lines.length) return res.status(400).json({ error: "Add at least one product line." });

    const po = {
      id: crypto.randomUUID(), supplier_id: body.supplierId || null,
      date: body.date, ref: String(body.ref || "").trim(),
      status: "received", created_at: new Date().toISOString(),
    };
    const stockUpdates = [];

    db.transaction(() => {
      // The parent row must exist before any purchase_order_lines row can
      // reference it — foreign_keys=ON enforces this per-statement, not just
      // at commit, so this insert has to come before the line-insert loop.
      db.prepare(
        "INSERT INTO purchase_orders (id, supplier_id, date, ref, status, created_at) VALUES (@id, @supplier_id, @date, @ref, @status, @created_at)"
      ).run(po);

      const insertLine = db.prepare(
        "INSERT INTO purchase_order_lines (purchase_order_id, product_id, qty, cost_price) VALUES (?, ?, ?, ?)"
      );
      for (const l of lines) {
        const p = db.prepare("SELECT * FROM products WHERE id = ?").get(l.productId);
        if (!p) continue;
        const newCost = weightedAverageCost(p.quantity, p.cost_price || 0, l.qty, l.costPrice);
        const newQty = p.quantity + l.qty;
        db.prepare("UPDATE products SET quantity = ?, cost_price = ?, updated_at = ? WHERE id = ?")
          .run(newQty, newCost, po.created_at, l.productId);
        insertLine.run(po.id, l.productId, l.qty, l.costPrice);
        stockUpdates.push({ productId: l.productId, quantity: newQty, costPrice: newCost });
      }
    })();

    const out = rowToPo(po, linesFor(po.id));
    broadcast("purchaseOrder.received", { purchaseOrder: out });
    if (stockUpdates.length) broadcast("stock.updated", { products: stockUpdates });
    res.status(201).json(out);
  });

  return router;
}
