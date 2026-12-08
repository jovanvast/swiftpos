// server/routes/discountRules.js — settings.js:366-420; checkout.js:53 (active-only lookup)
import express from "express";
import crypto from "node:crypto";
import { validateDiscountRule } from "../../shared/logic.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

function rowToRule(row) {
  return {
    id: row.id, name: row.name, type: row.type, value: row.value, scope: row.scope,
    productId: row.product_id, minQty: row.min_qty, minAmount: row.min_amount,
    active: !!row.active,
  };
}

export function createDiscountRulesRouter({ db, requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/", (req, res) => {
    const rows = req.query.active !== undefined
      ? db.prepare("SELECT * FROM discount_rules WHERE active = 1").all()
      : db.prepare("SELECT * FROM discount_rules").all();
    res.json(rows.map(rowToRule));
  });

  router.post("/", requireAdmin, (req, res) => {
    const body = req.body || {};
    const rule = {
      id: crypto.randomUUID(),
      name: String(body.name || "").trim(),
      type: body.type === "fixed" ? "fixed" : "pct",
      value: Number(body.value),
      scope: body.scope === "product" ? "product" : "cart",
    };
    if (!rule.name || !rule.value) return res.status(400).json({ error: "Name and value are required." });
    if (!validateDiscountRule(rule)) return res.status(400).json({ error: "Invalid discount rule." });
    db.prepare(
      "INSERT INTO discount_rules (id, name, type, value, scope, product_id, min_qty, min_amount, active) VALUES (@id, @name, @type, @value, @scope, @product_id, @min_qty, @min_amount, 1)"
    ).run({
      ...rule,
      product_id: rule.scope === "product" ? (body.productId || null) : null,
      min_qty: rule.scope === "product" ? (Number(body.minQty) || 0) : 0,
      min_amount: rule.scope === "cart" ? (Number(body.minAmount) || 0) : 0,
    });
    res.status(201).json(rowToRule(db.prepare("SELECT * FROM discount_rules WHERE id = ?").get(rule.id)));
  });

  router.put("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT * FROM discount_rules WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Discount rule not found." });
    const body = req.body || {};
    const merged = {
      id: existing.id,
      name: body.name !== undefined ? String(body.name).trim() : existing.name,
      type: body.type !== undefined ? (body.type === "fixed" ? "fixed" : "pct") : existing.type,
      value: body.value !== undefined ? Number(body.value) : existing.value,
      scope: body.scope !== undefined ? (body.scope === "product" ? "product" : "cart") : existing.scope,
      product_id: body.productId !== undefined ? body.productId : existing.product_id,
      min_qty: body.minQty !== undefined ? Number(body.minQty) : existing.min_qty,
      min_amount: body.minAmount !== undefined ? Number(body.minAmount) : existing.min_amount,
      active: body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
    };
    db.prepare(
      "UPDATE discount_rules SET name=@name, type=@type, value=@value, scope=@scope, product_id=@product_id, min_qty=@min_qty, min_amount=@min_amount, active=@active WHERE id=@id"
    ).run(merged);
    res.json(rowToRule(db.prepare("SELECT * FROM discount_rules WHERE id = ?").get(existing.id)));
  });

  router.delete("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT id FROM discount_rules WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Discount rule not found." });
    db.prepare("DELETE FROM discount_rules WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  return router;
}
