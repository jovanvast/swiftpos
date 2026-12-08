// server/routes/expenses.js — CRUD + date-range filter (app.js:405,428,603; reports.js:50)
import express from "express";
import crypto from "node:crypto";
import { validateExpense } from "../../shared/logic.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

function rowToExpense(row) {
  return { id: row.id, date: row.date, amount: row.amount, category: row.category, description: row.description || "" };
}

export function createExpensesRouter({ db, requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);

  router.get("/", (req, res) => {
    const { from, to } = req.query;
    let rows;
    if (from && to) {
      rows = db.prepare("SELECT * FROM expenses WHERE date >= ? AND date <= ? ORDER BY date DESC").all(from, to);
    } else {
      rows = db.prepare("SELECT * FROM expenses ORDER BY date DESC").all();
    }
    res.json(rows.map(rowToExpense));
  });

  router.post("/", requireAdmin, (req, res) => {
    const body = req.body || {};
    const expense = {
      id: crypto.randomUUID(),
      date: String(body.date || ""),
      amount: Number(body.amount),
    };
    if (!validateExpense(expense)) return res.status(400).json({ error: "Date and a valid amount are required." });
    db.prepare("INSERT INTO expenses (id, date, amount, category, description) VALUES (?, ?, ?, ?, ?)")
      .run(expense.id, expense.date, expense.amount, body.category || "", String(body.description || "").trim());
    res.status(201).json(rowToExpense(db.prepare("SELECT * FROM expenses WHERE id = ?").get(expense.id)));
  });

  router.delete("/:id", requireAdmin, (req, res) => {
    const existing = db.prepare("SELECT id FROM expenses WHERE id = ?").get(req.params.id);
    if (!existing) return res.status(404).json({ error: "Expense not found." });
    db.prepare("DELETE FROM expenses WHERE id = ?").run(req.params.id);
    res.json({ ok: true });
  });

  return router;
}
