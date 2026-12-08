// server/routes/reports.js — server-side reduction of the sales+expenses
// range query reports.js currently does client-side (renderReports, lines ~41-71).
import express from "express";
import { requireAdmin } from "../middleware/requireAdmin.js";

// Reports (revenue, profit margin, COGS, per-cashier breakdown) are
// business-financial data the UI already hides from staff (STAFF_HIDDEN_PANELS
// in js/app.js) — but a hidden nav button is not a permission check. Without
// this, any staff account could still pull the same numbers by calling these
// endpoints directly. Raw sales/expenses lists stay open (GET /api/sales,
// /api/expenses) since staff need those for checkout, returns, and the
// sidebar's today's-sales widget — only the aggregated reports are gated here.
export function createReportsRouter({ db, requireAuth }) {
  const router = express.Router();
  router.use(requireAuth);
  router.use(requireAdmin);

  router.get("/summary", (req, res) => {
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ error: "from and to are required (YYYY-MM-DD)." });

    const sales = db.prepare("SELECT * FROM sales WHERE created_at_date >= ? AND created_at_date <= ? AND status != 'voided'")
      .all(from, to)
      .map(s => ({ ...s, lines: JSON.parse(s.lines) }));
    const completed = sales.filter(s => s.status !== "return" && (s.status === "completed" || !s.status));
    const expenses = db.prepare("SELECT * FROM expenses WHERE date >= ? AND date <= ?").all(from, to);

    const revenue = sales.reduce((a, s) => a + s.total, 0);
    const expenseSum = expenses.reduce((a, e) => a + e.amount, 0);

    let statsCogs = 0;
    for (const s of sales) for (const l of s.lines) statsCogs += (l.costPrice || 0) * l.qty;
    const statsGross = revenue - statsCogs;
    const statsNet = statsGross - expenseSum;

    res.json({
      from, to,
      salesCount: completed.length,
      revenue, cogs: statsCogs, grossProfit: statsGross,
      expenses: expenseSum, netProfit: statsNet,
    });
  });

  // T-092: revenue and transaction count per staff member, for accountability
  // and performance visibility — sales.created_by_user_id was already tracked
  // on every sale, this just aggregates it.
  router.get("/by-cashier", (req, res) => {
    const { from, to } = req.query;
    if (!from || !to) return res.status(400).json({ error: "from and to are required (YYYY-MM-DD)." });
    const rows = db.prepare(
      `SELECT u.username AS username, COUNT(*) AS salesCount, COALESCE(SUM(s.total), 0) AS revenue
       FROM sales s JOIN users u ON u.id = s.created_by_user_id
       WHERE s.created_at_date >= ? AND s.created_at_date <= ? AND s.status = 'completed'
       GROUP BY s.created_by_user_id
       ORDER BY revenue DESC`
    ).all(from, to);
    res.json(rows);
  });

  return router;
}
