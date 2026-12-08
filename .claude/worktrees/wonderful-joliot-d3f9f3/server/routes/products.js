// server/routes/products.js — covers every db.products.* call site found in
// checkout.js, stock.js, app.js, settings.js.
import express from "express";
import crypto from "node:crypto";
import { validateProduct } from "../../shared/logic.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

function rowToProduct(row, supplierIds = []) {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    category: row.category,
    barcode: row.barcode || "",
    unitPrice: row.unit_price,
    costPrice: row.cost_price,
    quantity: row.quantity,
    reorderLevel: row.reorder_level,
    image: row.image || null,
    supplierIds,
    updatedAt: row.updated_at,
  };
}

export function createProductsRouter({ db, requireAuth, broadcast }) {
  const router = express.Router();
  router.use(requireAuth);

  function supplierIdsFor(productId) {
    return db.prepare("SELECT supplier_id FROM product_suppliers WHERE product_id = ?")
      .all(productId).map(r => r.supplier_id);
  }

  function supplierIdsForMany(productIds) {
    if (!productIds.length) return new Map();
    const placeholders = productIds.map(() => "?").join(",");
    const rows = db.prepare(`SELECT product_id, supplier_id FROM product_suppliers WHERE product_id IN (${placeholders})`).all(...productIds);
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r.product_id)) map.set(r.product_id, []);
      map.get(r.product_id).push(r.supplier_id);
    }
    return map;
  }

  function setSupplierIds(productId, supplierIds) {
    db.prepare("DELETE FROM product_suppliers WHERE product_id = ?").run(productId);
    const insert = db.prepare("INSERT INTO product_suppliers (product_id, supplier_id) VALUES (?, ?)");
    for (const sId of supplierIds || []) insert.run(productId, sId);
  }

  router.get("/", (req, res) => {
    const rows = db.prepare("SELECT * FROM products WHERE deleted = 0").all();
    const supMap = supplierIdsForMany(rows.map(r => r.id));
    res.json(rows.map(r => rowToProduct(r, supMap.get(r.id) || [])));
  });

  router.get("/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM products WHERE id = ? AND deleted = 0").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Product not found." });
    res.json(rowToProduct(row, supplierIdsFor(row.id)));
  });

  router.get("/by-sku/:sku", (req, res) => {
    const row = db.prepare("SELECT * FROM products WHERE sku = ? AND deleted = 0").get(req.params.sku);
    if (!row) return res.status(404).json({ error: "Product not found." });
    res.json(rowToProduct(row, supplierIdsFor(row.id)));
  });

  router.get("/by-barcode/:code", (req, res) => {
    const row = db.prepare("SELECT * FROM products WHERE barcode = ? AND deleted = 0").get(req.params.code);
    if (!row) return res.status(404).json({ error: "Product not found." });
    res.json(rowToProduct(row, supplierIdsFor(row.id)));
  });

  router.post("/bulk-get", (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    if (!ids.length) return res.json([]);
    const placeholders = ids.map(() => "?").join(",");
    const rows = db.prepare(`SELECT * FROM products WHERE id IN (${placeholders}) AND deleted = 0`).all(...ids);
    const supMap = supplierIdsForMany(rows.map(r => r.id));
    res.json(rows.map(r => rowToProduct(r, supMap.get(r.id) || [])));
  });

  router.post("/", requireAdmin, (req, res) => {
    const body = req.body || {};
    const product = {
      id: crypto.randomUUID(),
      sku: String(body.sku || "").trim(),
      name: String(body.name || "").trim(),
      unitPrice: Number(body.unitPrice),
      quantity: Math.max(0, Math.floor(Number(body.quantity) || 0)),
    };
    if (!validateProduct(product)) return res.status(400).json({ error: "SKU, name, price and quantity are required." });
    // sku carries a table-level UNIQUE constraint that doesn't know about
    // `deleted` (SQLite can't express a partial unique index without rebuilding
    // the table), so a soft-deleted product's SKU is never freed for reuse —
    // this check must match that reality, or a "free" SKU would still crash
    // with a raw UNIQUE constraint error instead of a clean 400.
    const taken = db.prepare("SELECT id FROM products WHERE sku = ?").get(product.sku);
    if (taken) return res.status(400).json({ error: "SKU already exists." });

    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO products (id, sku, name, category, barcode, unit_price, cost_price, quantity, reorder_level, image, updated_at) " +
      "VALUES (@id, @sku, @name, @category, @barcode, @unit_price, @cost_price, @quantity, @reorder_level, @image, @updated_at)"
    ).run({
      id: product.id, sku: product.sku, name: product.name,
      category: body.category || "General", barcode: body.barcode || "",
      unit_price: product.unitPrice, cost_price: Number(body.costPrice) || 0,
      quantity: product.quantity, reorder_level: Math.max(0, Math.floor(Number(body.reorderLevel) || 0)),
      image: body.image || null, updated_at: now,
    });
    setSupplierIds(product.id, body.supplierIds);
    const row = db.prepare("SELECT * FROM products WHERE id = ?").get(product.id);
    const out = rowToProduct(row, supplierIdsFor(product.id));
    broadcast("product.created", { product: out });
    res.status(201).json(out);
  });

  router.put("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT * FROM products WHERE id = ? AND deleted = 0").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Product not found." });
    const body = req.body || {};
    const sku = String(body.sku ?? existing.sku).trim();
    const taken = db.prepare("SELECT id FROM products WHERE sku = ? AND id != ?").get(sku, req.params.id);
    if (taken) return res.status(400).json({ error: "SKU already in use." });

    const merged = {
      id: existing.id, sku,
      name: String(body.name ?? existing.name).trim(),
      unitPrice: body.unitPrice != null ? Number(body.unitPrice) : existing.unit_price,
      quantity: body.quantity != null ? Math.max(0, Math.floor(Number(body.quantity))) : existing.quantity,
    };
    if (!validateProduct(merged)) return res.status(400).json({ error: "SKU, name, price and quantity are required." });

    const now = new Date().toISOString();
    db.prepare(
      "UPDATE products SET sku=@sku, name=@name, category=@category, barcode=@barcode, unit_price=@unit_price, " +
      "cost_price=@cost_price, quantity=@quantity, reorder_level=@reorder_level, image=@image, updated_at=@updated_at WHERE id=@id"
    ).run({
      id: existing.id, sku: merged.sku, name: merged.name,
      category: body.category ?? existing.category, barcode: body.barcode ?? existing.barcode,
      unit_price: merged.unitPrice, cost_price: body.costPrice != null ? Number(body.costPrice) : existing.cost_price,
      quantity: merged.quantity, reorder_level: body.reorderLevel != null ? Math.max(0, Math.floor(Number(body.reorderLevel))) : existing.reorder_level,
      image: body.image !== undefined ? body.image : existing.image, updated_at: now,
    });
    if (body.supplierIds !== undefined) setSupplierIds(existing.id, body.supplierIds);
    const row = db.prepare("SELECT * FROM products WHERE id = ?").get(existing.id);
    const out = rowToProduct(row, supplierIdsFor(existing.id));
    broadcast("product.updated", { product: out });
    res.json(out);
  });

  router.delete("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT id FROM products WHERE id = ? AND deleted = 0").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Product not found." });
    // Soft delete — see the `deleted` column comment in schema.sql. Historical
    // adjustments, PO lines, and discount rules keep a valid reference; the
    // product just stops appearing anywhere a normal query lists products.
    db.prepare("UPDATE products SET deleted = 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), req.params.id);
    broadcast("product.deleted", { productId: req.params.id });
    res.json({ ok: true });
  });

  return router;
}
