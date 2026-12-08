// server/routes/settings.js — getAllSettings/setSetting/exportJson/importJson
// equivalents, same merge/replace semantics as js/db.js.
import express from "express";
import {
  validateProduct, validateSale, validateSupplier, validateExpense,
  validateAdjustment, validatePurchaseOrder, validateDiscountRule, stripAuthSecrets,
  validateCustomer, validateCustomerPayment,
} from "../../shared/logic.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

function readAllSettings(db) {
  const rows = db.prepare("SELECT * FROM settings").all();
  const out = {};
  for (const r of rows) out[r.key] = JSON.parse(r.value);
  return out;
}

export function createSettingsRouter({ db, requireAuth }) {
  const router = express.Router();

  // Public: the login screen needs the business name/logo before a session
  // exists, so this is exempt from requireAuth below (same pattern as
  // /auth/config-status). Only non-sensitive branding fields are exposed.
  router.get("/branding", (req, res) => {
    const all = readAllSettings(db);
    res.json({ shopName: all.shopName || "", slogan: all.slogan || "", logo: all.logo || "" });
  });

  router.use(requireAuth);

  router.get("/", (req, res) => {
    res.json(readAllSettings(db));
  });

  router.put("/:key", requireAdmin, (req, res) => {
    const key = req.params.key;
    const value = req.body?.value;
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, JSON.stringify(value));
    res.json({ key, value });
  });

  router.get("/export", requireAdmin, (req, res) => {
    const products = db.prepare("SELECT * FROM products").all();
    const supplierMap = new Map();
    for (const r of db.prepare("SELECT * FROM product_suppliers").all()) {
      if (!supplierMap.has(r.product_id)) supplierMap.set(r.product_id, []);
      supplierMap.get(r.product_id).push(r.supplier_id);
    }
    const out = {
      version: 2,
      products: products.map(p => ({
        id: p.id, sku: p.sku, name: p.name, category: p.category, barcode: p.barcode || "",
        unitPrice: p.unit_price, costPrice: p.cost_price, quantity: p.quantity, reorderLevel: p.reorder_level,
        image: p.image || null, supplierIds: supplierMap.get(p.id) || [], deleted: !!p.deleted,
      })),
      sales: db.prepare("SELECT * FROM sales").all().map(s => ({
        id: s.id, invoiceNumber: s.invoice_number, createdAt: s.created_at, createdAtDate: s.created_at_date,
        paymentMethod: s.payment_method, ...(s.payment_reference ? { paymentReference: s.payment_reference } : {}),
        subtotal: s.subtotal, discount: s.discount, discountType: s.discount_type, discountValue: s.discount_value,
        autoDiscount: s.auto_discount, appliedRules: s.applied_rules ? JSON.parse(s.applied_rules) : [],
        tax: s.tax, taxRate: s.tax_rate, total: s.total, lines: JSON.parse(s.lines), status: s.status,
        ...(s.original_sale_id ? { originalSaleId: s.original_sale_id } : {}),
        ...(s.reason ? { reason: s.reason } : {}), ...(s.void_reason ? { voidReason: s.void_reason } : {}),
        ...(s.voided_at ? { voidedAt: s.voided_at } : {}),
        ...(s.customer_id ? { customerId: s.customer_id } : {}),
      })),
      suppliers: db.prepare("SELECT * FROM suppliers").all().map(s => ({ id: s.id, name: s.name, phone: s.phone || "", notes: s.notes || "" })),
      customers: db.prepare("SELECT * FROM customers").all().map(c => ({
        id: c.id, name: c.name, phone: c.phone || "", address: c.address || "",
        creditLimit: c.credit_limit, notes: c.notes || "", createdAt: c.created_at,
      })),
      customerPayments: db.prepare("SELECT * FROM customer_payments").all().map(p => ({
        id: p.id, customerId: p.customer_id, amount: p.amount, method: p.method || "", note: p.note || "", createdAt: p.created_at,
      })),
      expenses: db.prepare("SELECT * FROM expenses").all().map(e => ({ id: e.id, date: e.date, amount: e.amount, category: e.category, description: e.description || "" })),
      adjustments: db.prepare("SELECT * FROM adjustments").all().map(a => ({
        id: a.id, productId: a.product_id, delta: a.delta, oldQty: a.old_qty, newQty: a.new_qty,
        reason: a.reason, note: a.note || "", createdAt: a.created_at,
      })),
      purchaseOrders: db.prepare("SELECT * FROM purchase_orders").all().map(po => ({
        id: po.id, supplierId: po.supplier_id, date: po.date, ref: po.ref || "", status: po.status, createdAt: po.created_at,
        lines: db.prepare("SELECT * FROM purchase_order_lines WHERE purchase_order_id = ?").all(po.id)
          .map(l => ({ productId: l.product_id, qty: l.qty, costPrice: l.cost_price })),
      })),
      discountRules: db.prepare("SELECT * FROM discount_rules").all().map(r => ({
        id: r.id, name: r.name, type: r.type, value: r.value, scope: r.scope,
        productId: r.product_id, minQty: r.min_qty, minAmount: r.min_amount, active: !!r.active,
      })),
      settings: stripAuthSecrets(readAllSettings(db)),
    };
    res.json(out);
  });

  router.post("/import", requireAdmin, (req, res) => {
    const mode = req.body?.mode === "replace" ? "replace" : "merge";
    const parsed = req.body?.data;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return res.status(400).json({ error: "Invalid backup structure" });
    }

    const results = { imported: 0, skipped: 0, mode };

    try {
      db.transaction(() => {
        const prevInvoiceRow = db.prepare("SELECT value FROM settings WHERE key = 'lastInvoiceNumber'").get();
        const prevInvoice = prevInvoiceRow ? JSON.parse(prevInvoiceRow.value) : 0;

        if (mode === "replace") {
          for (const t of ["purchase_order_lines", "purchase_orders", "adjustments", "discount_rules", "expenses", "customer_payments", "sales", "customers", "product_suppliers", "products", "suppliers"]) {
            db.exec(`DELETE FROM ${t}`);
          }
        }

        if (Array.isArray(parsed.products)) {
          const valid = parsed.products.filter(validateProduct);
          results.skipped += parsed.products.length - valid.length;
          const stmt = db.prepare(
            "INSERT INTO products (id, sku, name, category, barcode, unit_price, cost_price, quantity, reorder_level, image, updated_at, deleted) " +
            "VALUES (@id, @sku, @name, @category, @barcode, @unit_price, @cost_price, @quantity, @reorder_level, @image, @updated_at, @deleted) " +
            "ON CONFLICT(id) DO UPDATE SET sku=excluded.sku, name=excluded.name, category=excluded.category, barcode=excluded.barcode, " +
            "unit_price=excluded.unit_price, cost_price=excluded.cost_price, quantity=excluded.quantity, reorder_level=excluded.reorder_level, image=excluded.image, updated_at=excluded.updated_at, deleted=excluded.deleted"
          );
          const supStmt = db.prepare("INSERT OR IGNORE INTO product_suppliers (product_id, supplier_id) VALUES (?, ?)");
          for (const p of valid) {
            stmt.run({
              id: p.id, sku: p.sku, name: p.name, category: p.category || "General", barcode: p.barcode || "",
              unit_price: p.unitPrice, cost_price: p.costPrice || 0, quantity: p.quantity, reorder_level: p.reorderLevel || 0,
              image: p.image || null, updated_at: new Date().toISOString(), deleted: p.deleted ? 1 : 0,
            });
            db.prepare("DELETE FROM product_suppliers WHERE product_id = ?").run(p.id);
            for (const sId of p.supplierIds || []) supStmt.run(p.id, sId);
          }
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.customers)) {
          const valid = parsed.customers.filter(validateCustomer);
          results.skipped += parsed.customers.length - valid.length;
          const stmt = db.prepare(
            "INSERT INTO customers (id, name, phone, address, credit_limit, notes, created_at) VALUES (@id, @name, @phone, @address, @credit_limit, @notes, @created_at) " +
            "ON CONFLICT(id) DO UPDATE SET name=excluded.name, phone=excluded.phone, address=excluded.address, credit_limit=excluded.credit_limit, notes=excluded.notes"
          );
          for (const c of valid) {
            stmt.run({
              id: c.id, name: c.name, phone: c.phone || "", address: c.address || "",
              credit_limit: c.creditLimit || 0, notes: c.notes || "", created_at: c.createdAt || new Date().toISOString(),
            });
          }
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.sales)) {
          const valid = parsed.sales.filter(validateSale);
          results.skipped += parsed.sales.length - valid.length;
          const stmt = db.prepare(
            "INSERT INTO sales (id, invoice_number, created_at, created_at_date, payment_method, payment_reference, subtotal, discount, discount_type, discount_value, auto_discount, applied_rules, tax, tax_rate, total, lines, status, original_sale_id, reason, void_reason, voided_at, customer_id) " +
            "VALUES (@id, @invoice_number, @created_at, @created_at_date, @payment_method, @payment_reference, @subtotal, @discount, @discount_type, @discount_value, @auto_discount, @applied_rules, @tax, @tax_rate, @total, @lines, @status, @original_sale_id, @reason, @void_reason, @voided_at, @customer_id) " +
            "ON CONFLICT(id) DO UPDATE SET lines=excluded.lines, status=excluded.status, void_reason=excluded.void_reason, voided_at=excluded.voided_at"
          );
          for (const s of valid) {
            stmt.run({
              id: s.id, invoice_number: s.invoiceNumber || s.id, created_at: s.createdAt, created_at_date: s.createdAtDate || s.createdAt?.slice(0, 10),
              payment_method: s.paymentMethod || null, payment_reference: s.paymentReference || null,
              subtotal: s.subtotal || 0, discount: s.discount || 0, discount_type: s.discountType || "none", discount_value: s.discountValue || 0,
              auto_discount: s.autoDiscount || 0, applied_rules: JSON.stringify(s.appliedRules || []),
              tax: s.tax || 0, tax_rate: s.taxRate || 0, total: s.total, lines: JSON.stringify(s.lines || []),
              status: s.status || "completed", original_sale_id: s.originalSaleId || null,
              reason: s.reason || null, void_reason: s.voidReason || null, voided_at: s.voidedAt || null,
              customer_id: s.customerId || null,
            });
          }
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.customerPayments)) {
          const valid = parsed.customerPayments.filter(validateCustomerPayment);
          results.skipped += parsed.customerPayments.length - valid.length;
          const stmt = db.prepare(
            "INSERT INTO customer_payments (id, customer_id, amount, method, note, created_at) VALUES (@id, @customer_id, @amount, @method, @note, @created_at) ON CONFLICT(id) DO NOTHING"
          );
          for (const p of valid) {
            stmt.run({ id: p.id, customer_id: p.customerId, amount: p.amount, method: p.method || "", note: p.note || "", created_at: p.createdAt });
          }
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.suppliers)) {
          const valid = parsed.suppliers.filter(validateSupplier);
          results.skipped += parsed.suppliers.length - valid.length;
          const stmt = db.prepare("INSERT INTO suppliers (id, name, phone, notes) VALUES (@id, @name, @phone, @notes) ON CONFLICT(id) DO UPDATE SET name=excluded.name, phone=excluded.phone, notes=excluded.notes");
          for (const s of valid) stmt.run({ id: s.id, name: s.name, phone: s.phone || "", notes: s.notes || "" });
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.expenses)) {
          const valid = parsed.expenses.filter(validateExpense);
          results.skipped += parsed.expenses.length - valid.length;
          const stmt = db.prepare("INSERT INTO expenses (id, date, amount, category, description) VALUES (@id, @date, @amount, @category, @description) ON CONFLICT(id) DO UPDATE SET date=excluded.date, amount=excluded.amount, category=excluded.category, description=excluded.description");
          for (const e of valid) stmt.run({ id: e.id, date: e.date, amount: e.amount, category: e.category || "", description: e.description || "" });
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.adjustments)) {
          const valid = parsed.adjustments.filter(validateAdjustment);
          results.skipped += parsed.adjustments.length - valid.length;
          const stmt = db.prepare("INSERT INTO adjustments (id, product_id, delta, old_qty, new_qty, reason, note, created_at) VALUES (@id, @product_id, @delta, @old_qty, @new_qty, @reason, @note, @created_at) ON CONFLICT(id) DO NOTHING");
          for (const a of valid) stmt.run({ id: a.id, product_id: a.productId, delta: a.delta, old_qty: a.oldQty ?? null, new_qty: a.newQty ?? null, reason: a.reason || "", note: a.note || "", created_at: a.createdAt });
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.purchaseOrders)) {
          const valid = parsed.purchaseOrders.filter(validatePurchaseOrder);
          results.skipped += parsed.purchaseOrders.length - valid.length;
          const stmt = db.prepare("INSERT INTO purchase_orders (id, supplier_id, date, ref, status, created_at) VALUES (@id, @supplier_id, @date, @ref, @status, @created_at) ON CONFLICT(id) DO NOTHING");
          const lineStmt = db.prepare("INSERT INTO purchase_order_lines (purchase_order_id, product_id, qty, cost_price) VALUES (?, ?, ?, ?)");
          for (const po of valid) {
            stmt.run({ id: po.id, supplier_id: po.supplierId || null, date: po.date || null, ref: po.ref || "", status: po.status || "received", created_at: po.createdAt });
            db.prepare("DELETE FROM purchase_order_lines WHERE purchase_order_id = ?").run(po.id);
            for (const l of po.lines) lineStmt.run(po.id, l.productId, l.qty, l.costPrice);
          }
          results.imported += valid.length;
        }
        if (Array.isArray(parsed.discountRules)) {
          const valid = parsed.discountRules.filter(validateDiscountRule);
          results.skipped += parsed.discountRules.length - valid.length;
          const stmt = db.prepare("INSERT INTO discount_rules (id, name, type, value, scope, product_id, min_qty, min_amount, active) VALUES (@id, @name, @type, @value, @scope, @product_id, @min_qty, @min_amount, @active) ON CONFLICT(id) DO UPDATE SET name=excluded.name, type=excluded.type, value=excluded.value, scope=excluded.scope, product_id=excluded.product_id, min_qty=excluded.min_qty, min_amount=excluded.min_amount, active=excluded.active");
          for (const r of valid) stmt.run({ id: r.id, name: r.name, type: r.type, value: r.value, scope: r.scope, product_id: r.productId || null, min_qty: r.minQty || 0, min_amount: r.minAmount || 0, active: r.active ? 1 : 0 });
          results.imported += valid.length;
        }

        const incomingSettings = stripAuthSecrets(parsed.settings && typeof parsed.settings === "object" ? parsed.settings : {});
        const upsertSetting = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
        for (const [key, value] of Object.entries(incomingSettings)) upsertSetting.run(key, JSON.stringify(value));

        const importedInv = Number(incomingSettings.lastInvoiceNumber);
        const nextCounter = Math.max(prevInvoice, Number.isFinite(importedInv) ? importedInv : 0);
        upsertSetting.run("lastInvoiceNumber", JSON.stringify(nextCounter));
      })();
    } catch (err) {
      return res.status(400).json({ error: err.message || "Import failed." });
    }

    res.json(results);
  });

  return router;
}

export { readAllSettings };
