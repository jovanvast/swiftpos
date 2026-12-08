// server/routes/sales.js — the critical endpoint group. POST /sales mirrors
// checkout.js's finalizeSale (lines ~339-376) but recomputes totals server-side
// from authoritative product prices/discount rules/tax rate rather than
// trusting client-sent amounts (the same "never trust the client for money"
// principle the original app already applied to the stock re-check).
// POST /sales/:id/returns mirrors returns.js's processReturn (lines ~169-234).
// POST /sales/:id/void mirrors reports.js's voidSale (lines ~313-331).
import express from "express";
import crypto from "node:crypto";
import {
  computeCartTotals, lineTotalAfterDiscount, saleTaxRate, computeReturnRefund,
} from "../../shared/logic.js";
import { withInvoiceNumber } from "../lib/invoiceNumber.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { getCustomerBalance } from "./customers.js";
import { requireOpenCashShift } from "../lib/cash-shifts.js";

function rowToSale(row) {
  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    createdAt: row.created_at,
    createdAtDate: row.created_at_date,
    paymentMethod: row.payment_method,
    ...(row.payment_reference ? { paymentReference: row.payment_reference } : {}),
    ...(row.cash_received != null ? { cashReceived: row.cash_received } : {}),
    ...(row.change_given != null ? { changeGiven: row.change_given } : {}),
    ...(row.shift_id ? { shiftId: row.shift_id } : {}),
    subtotal: row.subtotal,
    discount: row.discount,
    discountType: row.discount_type,
    discountValue: row.discount_value,
    autoDiscount: row.auto_discount,
    appliedRules: row.applied_rules ? JSON.parse(row.applied_rules) : [],
    tax: row.tax,
    taxRate: row.tax_rate,
    total: row.total,
    lines: JSON.parse(row.lines),
    status: row.status,
    ...(row.customer_id ? { customerId: row.customer_id } : {}),
    ...(row.original_sale_id ? { originalSaleId: row.original_sale_id } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.void_reason ? { voidReason: row.void_reason } : {}),
    ...(row.voided_at ? { voidedAt: row.voided_at } : {}),
    // Present whenever the row came from SALE_SELECT_WITH_CASHIER (every
    // sales route uses it) — omitted like every other optional field above
    // if a caller ever passes in a plain, un-joined row.
    ...(row.created_by_username ? { createdByUsername: row.created_by_username } : {}),
  };
}

// Sales list/detail reads join in the cashier's username so the admin UI can
// show "which user made which sale" without a second round trip per row —
// deleting a user with historical sales is already blocked (see DELETE
// /users/:id), so created_by_user_id always resolves when present.
const SALE_SELECT_WITH_CASHIER =
  "SELECT sales.*, u.username AS created_by_username FROM sales LEFT JOIN users u ON u.id = sales.created_by_user_id";

function getSettingValue(db, key, fallback) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? JSON.parse(row.value) : fallback;
}

export function createSalesRouter({ db, requireAuth, broadcast }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/", (req, res) => {
    const { createdAtDate, invoiceNumber, invoiceNumberPrefix, status, from, to, originalSaleId } = req.query;
    let sql = `${SALE_SELECT_WITH_CASHIER} WHERE 1=1`;
    const params = [];
    if (createdAtDate) { sql += " AND created_at_date = ?"; params.push(createdAtDate); }
    if (invoiceNumber) { sql += " AND invoice_number = ? COLLATE NOCASE"; params.push(invoiceNumber); }
    if (invoiceNumberPrefix) { sql += " AND invoice_number LIKE ? COLLATE NOCASE"; params.push(`${invoiceNumberPrefix}%`); }
    if (status) { sql += " AND status = ?"; params.push(status); }
    if (originalSaleId) { sql += " AND original_sale_id = ?"; params.push(originalSaleId); }
    if (from && to) { sql += " AND created_at_date >= ? AND created_at_date <= ?"; params.push(from, to); }
    sql += " ORDER BY sales.created_at DESC";
    res.json(db.prepare(sql).all(...params).map(rowToSale));
  });

  router.get("/recent", (req, res) => {
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 20));
    res.json(db.prepare(`${SALE_SELECT_WITH_CASHIER} ORDER BY sales.created_at DESC LIMIT ?`).all(limit).map(rowToSale));
  });

  router.get("/:id", (req, res) => {
    const row = db.prepare(`${SALE_SELECT_WITH_CASHIER} WHERE sales.id = ?`).get(req.params.id);
    if (!row) return res.status(404).json({ error: "Sale not found." });
    res.json(rowToSale(row));
  });

  router.post("/bulk-get", (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    if (!ids.length) return res.json([]);
    const placeholders = ids.map(() => "?").join(",");
    res.json(db.prepare(`${SALE_SELECT_WITH_CASHIER} WHERE sales.id IN (${placeholders})`).all(...ids).map(rowToSale));
  });

  // ── Complete sale ────────────────────────────────────────────────────────────
  router.post("/", (req, res) => {
    const body = req.body || {};
    const requestedLines = Array.isArray(body.lines) ? body.lines : [];
    if (!requestedLines.length) return res.status(400).json({ error: "Cart is empty." });
    const paymentMethod = body.paymentMethod || "cash";
    const discountType = body.discountType || "none";
    const discountValue = Number(body.discountValue) || 0;
    const paymentReference = body.paymentReference || null;
    const customerId = body.customerId || null;

    if (paymentMethod === "credit" && !customerId) {
      return res.status(400).json({ error: "A customer must be selected for a credit sale." });
    }
    let customer = null;
    if (customerId) {
      customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(customerId);
      if (!customer) return res.status(400).json({ error: "Customer not found." });
    }

    let savedSale;
    try {
      savedSale = withInvoiceNumber(db, (invoiceNumber) => {
        // Authoritative re-check + price lookup — never trust client-sent prices/totals.
        const lines = [];
        for (const rl of requestedLines) {
          const p = db.prepare("SELECT * FROM products WHERE id = ?").get(rl.productId);
          const qty = Math.floor(Number(rl.qty) || 0);
          if (!p || qty <= 0 || qty > p.quantity) {
            throw Object.assign(new Error(`Stock changed for ${p?.name || rl.productId}. Please review the cart and retry.`), { status: 409 });
          }
          const lineTotal = lineTotalAfterDiscount(p.unit_price, qty, rl.lineDiscount);
          lines.push({
            productId: p.id, sku: p.sku, name: p.name, unitPrice: p.unit_price,
            costPrice: p.cost_price || 0, qty, lineDiscount: rl.lineDiscount || { type: "none", value: 0 }, lineTotal,
          });
        }

        const manualDiscount = { type: discountType, value: discountValue };
        const rules = db.prepare("SELECT * FROM discount_rules WHERE active = 1").all().map(r => ({
          id: r.id, name: r.name, type: r.type, value: r.value, scope: r.scope,
          productId: r.product_id, minQty: r.min_qty, minAmount: r.min_amount,
        }));
        const taxRateValue = Number(getSettingValue(db, "taxRate", 0)) || 0;
        const { sub, totalDiscount: discount, autoDiscount, appliedRules, tax, total } =
          computeCartTotals(lines, manualDiscount, rules, taxRateValue);

        let cashReceived = null;
        let changeGiven = null;
        let cashShiftId = null;
        if (paymentMethod === "cash") {
          cashShiftId = requireOpenCashShift(db, body.registerId, req.user).id;
          const rawCashReceived = body.cashReceived;
          cashReceived = rawCashReceived == null || rawCashReceived === "" ? total : Number(rawCashReceived);
          if (!Number.isFinite(cashReceived) || cashReceived < total) {
            throw Object.assign(new Error("Cash received must be at least the sale total."), { status: 400 });
          }
          changeGiven = Number((cashReceived - total).toFixed(2));
        }

        if (paymentMethod === "credit" && customer) {
          const projectedBalance = getCustomerBalance(db, customer.id) + total;
          if (projectedBalance > customer.credit_limit) {
            throw Object.assign(
              new Error(`This sale would put ${customer.name} over their credit limit.`),
              { status: 400 }
            );
          }
        }

        const stockUpdates = [];
        for (const line of lines) {
          const current = db.prepare("SELECT quantity FROM products WHERE id = ?").get(line.productId).quantity;
          const newQty = current - line.qty;
          db.prepare("UPDATE products SET quantity = ? WHERE id = ?").run(newQty, line.productId);
          stockUpdates.push({ productId: line.productId, quantity: newQty });
        }

        const sale = {
          id: crypto.randomUUID(), invoice_number: invoiceNumber,
          created_at: new Date().toISOString(), created_at_date: new Date().toISOString().slice(0, 10),
          payment_method: paymentMethod, payment_reference: paymentReference,
          cash_received: cashReceived, change_given: changeGiven,
          shift_id: cashShiftId,
          subtotal: sub, discount, discount_type: discountType, discount_value: discountValue,
          auto_discount: autoDiscount, applied_rules: JSON.stringify(appliedRules),
          tax, tax_rate: taxRateValue, total, lines: JSON.stringify(lines),
          status: "completed", created_by_user_id: req.user.id, customer_id: customerId,
        };
        db.prepare(
          "INSERT INTO sales (id, invoice_number, created_at, created_at_date, payment_method, payment_reference, cash_received, change_given, shift_id, " +
          "subtotal, discount, discount_type, discount_value, auto_discount, applied_rules, tax, tax_rate, total, lines, status, created_by_user_id, customer_id) " +
          "VALUES (@id, @invoice_number, @created_at, @created_at_date, @payment_method, @payment_reference, @cash_received, @change_given, @shift_id, " +
          "@subtotal, @discount, @discount_type, @discount_value, @auto_discount, @applied_rules, @tax, @tax_rate, @total, @lines, @status, @created_by_user_id, @customer_id)"
        ).run(sale);
        return { sale, stockUpdates };
      });
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message || "Could not complete the sale." });
    }

    const out = rowToSale(db.prepare(`${SALE_SELECT_WITH_CASHIER} WHERE sales.id = ?`).get(savedSale.sale.id));
    broadcast("sale.completed", { sale: out });
    broadcast("stock.updated", { products: savedSale.stockUpdates });
    res.status(201).json(out);
  });

  // ── Process return ──────────────────────────────────────────────────────────
  router.post("/:id/returns", (req, res) => {
    const selections = Array.isArray(req.body?.selections) ? req.body.selections : [];
    if (!selections.length) return res.status(400).json({ error: "Select at least one line to return." });

    let result;
    try {
      result = withInvoiceNumber(db, (invoiceNumber) => {
        const original = db.prepare("SELECT * FROM sales WHERE id = ?").get(req.params.id);
        if (!original) throw Object.assign(new Error("Original sale not found."), { status: 404 });
        if (original.status === "voided") throw Object.assign(new Error("A voided sale cannot be returned."), { status: 400 });
        const returnShiftId = original.payment_method === "cash"
          ? requireOpenCashShift(db, req.body?.registerId, req.user).id
          : null;

        const origLines = JSON.parse(original.lines);
        for (const sel of selections) {
          const line = origLines[sel.index];
          if (!line) throw Object.assign(new Error("Invalid return selection."), { status: 400 });
          const remaining = Math.max(0, (line.qty || 0) - (line.returnedQty || 0));
          if (sel.qty > remaining) {
            throw Object.assign(new Error(`Only ${remaining} unit(s) of ${line.name} remain returnable.`), { status: 400 });
          }
        }

        const updatedLines = origLines.map((l, i) => {
          const hit = selections.find(x => x.index === i);
          return hit ? { ...l, returnedQty: (l.returnedQty || 0) + hit.qty } : l;
        });
        db.prepare("UPDATE sales SET lines = ? WHERE id = ?").run(JSON.stringify(updatedLines), original.id);

        const returnLines = [];
        const stockUpdates = [];
        for (const sel of selections) {
          const src = origLines[sel.index];
          if (!src || !(sel.qty > 0)) continue;
          const unit = src.qty > 0 ? src.lineTotal / src.qty : 0;
          returnLines.push({ ...src, qty: -sel.qty, lineTotal: -unit * sel.qty });
          const p = db.prepare("SELECT * FROM products WHERE id = ?").get(src.productId);
          if (p) {
            const newQty = (Number(p.quantity) || 0) + sel.qty;
            db.prepare("UPDATE products SET quantity = ? WHERE id = ?").run(newQty, src.productId);
            stockUpdates.push({ productId: src.productId, quantity: newQty });
          }
        }

        const rate = saleTaxRate({ taxRate: original.tax_rate, subtotal: original.subtotal, discount: original.discount, tax: original.tax });
        const { refundSubtotal, refundTax, refundTotal } = computeReturnRefund(origLines, selections, rate);

        const returnSale = {
          id: crypto.randomUUID(), invoice_number: invoiceNumber,
          created_at: new Date().toISOString(), created_at_date: new Date().toISOString().slice(0, 10),
          payment_method: original.payment_method, payment_reference: null,
          cash_received: null, change_given: null, shift_id: returnShiftId,
          subtotal: -refundSubtotal, discount: 0, discount_type: "none", discount_value: 0,
          auto_discount: 0, applied_rules: JSON.stringify([]),
          tax: -refundTax, tax_rate: rate, total: -refundTotal, lines: JSON.stringify(returnLines),
          status: "return", original_sale_id: original.id, reason: "Customer return",
          created_by_user_id: req.user.id, customer_id: original.customer_id,
        };
        db.prepare(
          "INSERT INTO sales (id, invoice_number, created_at, created_at_date, payment_method, payment_reference, shift_id, " +
          "subtotal, discount, discount_type, discount_value, auto_discount, applied_rules, tax, tax_rate, total, lines, status, original_sale_id, reason, created_by_user_id, customer_id) " +
          "VALUES (@id, @invoice_number, @created_at, @created_at_date, @payment_method, @payment_reference, @shift_id, " +
          "@subtotal, @discount, @discount_type, @discount_value, @auto_discount, @applied_rules, @tax, @tax_rate, @total, @lines, @status, @original_sale_id, @reason, @created_by_user_id, @customer_id)"
        ).run(returnSale);

        return { returnSaleId: returnSale.id, originalSaleId: original.id, stockUpdates };
      });
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message || "Could not process the return." });
    }

    const out = rowToSale(db.prepare(`${SALE_SELECT_WITH_CASHIER} WHERE sales.id = ?`).get(result.returnSaleId));
    broadcast("sale.returned", { sale: out, originalSaleId: result.originalSaleId });
    if (result.stockUpdates.length) broadcast("stock.updated", { products: result.stockUpdates });
    res.status(201).json(out);
  });

  // ── Void sale ────────────────────────────────────────────────────────────────
  router.post("/:id/void", requireAdmin, (req, res) => {
    const reason = String(req.body?.reason || "").slice(0, 200);
    let result;
    try {
      result = db.transaction(() => {
        const s = db.prepare("SELECT * FROM sales WHERE id = ?").get(req.params.id);
        if (!s) throw Object.assign(new Error("Sale not found."), { status: 404 });
        if (s.status !== "completed") throw Object.assign(new Error("Only completed sales can be voided."), { status: 400 });
        const lines = JSON.parse(s.lines);
        if (lines.some(l => (l.returnedQty || 0) > 0)) {
          throw Object.assign(new Error("A sale with returned items cannot be voided."), { status: 400 });
        }
        const stockUpdates = [];
        for (const l of lines) {
          if (!(l.qty > 0)) continue;
          const p = db.prepare("SELECT * FROM products WHERE id = ?").get(l.productId);
          if (p) {
            const newQty = (Number(p.quantity) || 0) + l.qty;
            db.prepare("UPDATE products SET quantity = ? WHERE id = ?").run(newQty, l.productId);
            stockUpdates.push({ productId: l.productId, quantity: newQty });
          }
        }
        const voidedAt = new Date().toISOString();
        db.prepare("UPDATE sales SET status='voided', voided_at=?, void_reason=? WHERE id=?").run(voidedAt, reason, s.id);
        return { stockUpdates };
      })();
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message || "Could not void the sale." });
    }

    const out = rowToSale(db.prepare(`${SALE_SELECT_WITH_CASHIER} WHERE sales.id = ?`).get(req.params.id));
    broadcast("sale.voided", { saleId: req.params.id, voidReason: reason });
    if (result.stockUpdates.length) broadcast("stock.updated", { products: result.stockUpdates });
    res.json(out);
  });

  return router;
}
