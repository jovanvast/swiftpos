// server/routes/customers.js — customer records + credit-sale accounts
// receivable (T-080/T-081/T-082). A customer's balance is always derived from
// sales + customer_payments rows, never stored — see schema.sql's comment on
// customer_payments for why.
import express from "express";
import crypto from "node:crypto";
import { validateCustomer } from "../../shared/logic.js";
import { requireAdmin } from "../middleware/requireAdmin.js";
import { requireOpenCashShift } from "../lib/cash-shifts.js";

function rowToCustomer(row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone || "",
    address: row.address || "",
    creditLimit: row.credit_limit,
    notes: row.notes || "",
    createdAt: row.created_at,
  };
}

function rowToPayment(row) {
  return {
    id: row.id,
    customerId: row.customer_id,
    amount: row.amount,
    method: row.method || "",
    note: row.note || "",
    createdAt: row.created_at,
  };
}

/** Total ever paid by this customer, across all recorded payments. */
export function getCustomerTotalPaid(db, customerId) {
  return db.prepare(
    "SELECT COALESCE(SUM(amount), 0) AS t FROM customer_payments WHERE customer_id = ?"
  ).get(customerId).t;
}

/** Outstanding balance: sum of credit-sale totals (completed + their returns) minus payments. */
export function getCustomerBalance(db, customerId) {
  const salesTotal = db.prepare(
    "SELECT COALESCE(SUM(total), 0) AS t FROM sales WHERE customer_id = ? AND payment_method = 'credit' AND status IN ('completed', 'return')"
  ).get(customerId).t;
  return salesTotal - getCustomerTotalPaid(db, customerId);
}

export function createCustomersRouter({ db, requireAuth, broadcast }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/", (req, res) => {
    const rows = db.prepare("SELECT * FROM customers ORDER BY name COLLATE NOCASE").all();
    res.json(rows.map(r => ({
      ...rowToCustomer(r),
      balance: getCustomerBalance(db, r.id),
      totalPaid: getCustomerTotalPaid(db, r.id),
    })));
  });

  router.get("/:id", (req, res) => {
    const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(req.params.id);
    if (!row) return res.status(404).json({ error: "Customer not found." });
    const sales = db.prepare(
      "SELECT id, invoice_number, created_at, total, status FROM sales WHERE customer_id = ? ORDER BY created_at DESC"
    ).all(row.id).map(s => ({
      id: s.id, invoiceNumber: s.invoice_number, createdAt: s.created_at, total: s.total, status: s.status,
    }));
    const payments = db.prepare("SELECT * FROM customer_payments WHERE customer_id = ? ORDER BY created_at DESC")
      .all(row.id).map(rowToPayment);
    res.json({
      ...rowToCustomer(row),
      balance: getCustomerBalance(db, row.id),
      totalPaid: getCustomerTotalPaid(db, row.id),
      sales, payments,
    });
  });

  router.post("/", requireAdmin, (req, res) => {
    const body = req.body || {};
    const customer = { id: crypto.randomUUID(), name: String(body.name || "").trim() };
    if (!validateCustomer(customer)) return res.status(400).json({ error: "Customer name is required." });
    const creditLimit = Number(body.creditLimit) >= 0 ? Number(body.creditLimit) : 0;
    db.prepare("INSERT INTO customers (id, name, phone, address, credit_limit, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(customer.id, customer.name, String(body.phone || "").trim(), String(body.address || "").trim(), creditLimit, String(body.notes || "").trim(), new Date().toISOString());
    const created = rowToCustomer(db.prepare("SELECT * FROM customers WHERE id = ?").get(customer.id));
    broadcast("customer.created", { customer: created });
    res.status(201).json({ ...created, balance: 0 });
  });

  router.put("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT * FROM customers WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Customer not found." });
    const body = req.body || {};
    const customer = {
      id: existing.id,
      name: body.name !== undefined ? String(body.name || "").trim() : existing.name,
    };
    if (!validateCustomer(customer)) return res.status(400).json({ error: "Customer name is required." });
    const phone = body.phone !== undefined ? String(body.phone || "").trim() : existing.phone;
    const address = body.address !== undefined ? String(body.address || "").trim() : existing.address;
    const notes = body.notes !== undefined ? String(body.notes || "").trim() : existing.notes;
    const creditLimit = body.creditLimit !== undefined
      ? (Number(body.creditLimit) >= 0 ? Number(body.creditLimit) : existing.credit_limit)
      : existing.credit_limit;
    db.prepare("UPDATE customers SET name=?, phone=?, address=?, credit_limit=?, notes=? WHERE id=?")
      .run(customer.name, phone, address, creditLimit, notes, customer.id);
    const updated = rowToCustomer(db.prepare("SELECT * FROM customers WHERE id = ?").get(customer.id));
    broadcast("customer.updated", { customer: updated });
    res.json({ ...updated, balance: getCustomerBalance(db, customer.id) });
  });

  router.delete("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT id FROM customers WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Customer not found." });
    const hasSales = db.prepare("SELECT 1 FROM sales WHERE customer_id = ? LIMIT 1").get(req.params.id);
    if (hasSales) return res.status(400).json({ error: "Cannot delete a customer with sales history." });
    db.prepare("DELETE FROM customers WHERE id = ?").run(req.params.id);
    broadcast("customer.deleted", { customerId: req.params.id });
    res.json({ ok: true });
  });

  // ── Record a payment against the customer's balance ──────────────────────────
  router.post("/:id/payments", (req, res) => {
    const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(req.params.id);
    if (!customer) return res.status(404).json({ error: "Customer not found." });
    const amount = Number(req.body?.amount);
    if (!(amount > 0)) return res.status(400).json({ error: "Payment amount must be greater than zero." });
    const method = String(req.body?.method || "cash").trim().toLowerCase();
    let shift = null;
    if (method === "cash") {
      try { shift = requireOpenCashShift(db, req.body?.registerId, req.user); }
      catch (err) { return res.status(err.status || 400).json({ error: err.message }); }
    }
    const payment = {
      id: crypto.randomUUID(), customer_id: customer.id, amount,
      method, note: String(req.body?.note || "").trim(), shift_id: shift?.id || null,
      created_at: new Date().toISOString(), created_by_user_id: req.user.id,
    };
    db.prepare(
      "INSERT INTO customer_payments (id, customer_id, amount, method, note, shift_id, created_at, created_by_user_id) " +
      "VALUES (@id, @customer_id, @amount, @method, @note, @shift_id, @created_at, @created_by_user_id)"
    ).run(payment);
    const balance = getCustomerBalance(db, customer.id);
    if (shift) broadcast("cashShift.updated", { registerId: shift.register_id });
    broadcast("customer.payment", { customerId: customer.id, balance });
    res.status(201).json({ ...rowToPayment(db.prepare("SELECT * FROM customer_payments WHERE id = ?").get(payment.id)), balance });
  });

  return router;
}
