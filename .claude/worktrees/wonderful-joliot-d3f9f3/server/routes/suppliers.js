// server/routes/suppliers.js — plain CRUD (app.js:369,393,590; settings.js:61; stock.js:116)
import express from "express";
import crypto from "node:crypto";
import { validateSupplier } from "../../shared/logic.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

function rowToSupplier(row) {
  return { id: row.id, name: row.name, phone: row.phone || "", notes: row.notes || "" };
}

export function createSuppliersRouter({ db, requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/", (req, res) => {
    res.json(db.prepare("SELECT * FROM suppliers").all().map(rowToSupplier));
  });

  router.post("/", requireAdmin, (req, res) => {
    const body = req.body || {};
    const supplier = { id: crypto.randomUUID(), name: String(body.name || "").trim() };
    if (!validateSupplier(supplier)) return res.status(400).json({ error: "Supplier name is required." });
    db.prepare("INSERT INTO suppliers (id, name, phone, notes) VALUES (?, ?, ?, ?)")
      .run(supplier.id, supplier.name, String(body.phone || "").trim(), String(body.notes || "").trim());
    res.status(201).json(rowToSupplier(db.prepare("SELECT * FROM suppliers WHERE id = ?").get(supplier.id)));
  });

  router.put("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Supplier not found." });
    const body = req.body || {};
    const supplier = {
      id: existing.id,
      name: body.name !== undefined ? String(body.name || "").trim() : existing.name,
    };
    if (!validateSupplier(supplier)) return res.status(400).json({ error: "Supplier name is required." });
    const phone = body.phone !== undefined ? String(body.phone || "").trim() : existing.phone;
    const notes = body.notes !== undefined ? String(body.notes || "").trim() : existing.notes;
    db.prepare("UPDATE suppliers SET name=?, phone=?, notes=? WHERE id=?")
      .run(supplier.name, phone, notes, supplier.id);
    res.json(rowToSupplier(db.prepare("SELECT * FROM suppliers WHERE id = ?").get(supplier.id)));
  });

  router.delete("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT id FROM suppliers WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Supplier not found." });
    // T-072: suppliers.id is a real foreign key from purchase_orders (and
    // product_suppliers), so deleting a referenced supplier would otherwise
    // fail with a raw FOREIGN KEY constraint error — surface it as a normal
    // validation message instead, matching the customer-with-sales-history guard.
    const linkedProduct = db.prepare("SELECT 1 FROM product_suppliers WHERE supplier_id = ? LIMIT 1").get(req.params.id);
    if (linkedProduct) return res.status(400).json({ error: "Cannot delete a supplier that is still linked to products. Unlink it from those products first." });
    const linkedPO = db.prepare("SELECT 1 FROM purchase_orders WHERE supplier_id = ? LIMIT 1").get(req.params.id);
    if (linkedPO) return res.status(400).json({ error: "Cannot delete a supplier with purchase order history." });
    db.prepare("DELETE FROM suppliers WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  return router;
}
