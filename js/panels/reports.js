// js/panels/reports.js — Reports, reorder, sale detail, void
import {
  getSales, getSale, getExpenses, getProducts, getSuppliers,
  voidSaleApi, formatMoney, getSalesByCashier,
} from "../api-client.js";
import { localDateISO } from "../logic.js";
import { renderBarChart, renderHBarChart, renderDonutChart } from "../charts.js";
import {
  esc, toast, confirmModal, promptModal, trapModalFocus,
  saleStatusBadge as saleStatusBadgeUtil,
} from "../ui-utils.js";
import {
  currency,
  setLastReportSales, setLastReportRange,
} from "../state.js";
import { requireAdmin } from "../auth-utils.js";
import { isCurrentUserAdmin } from "../auth.js";

// ── Cross-panel callbacks (set by init) ────────────────────────────────────────
let renderStatusBar, renderCatalog, renderStock;

export function init(callbacks) {
  renderStatusBar = callbacks.renderStatusBar;
  renderCatalog = callbacks.renderCatalog;
  renderStock = callbacks.renderStock;
}

// ── Date range parsing ─────────────────────────────────────────────────────────
export function parseRange() {
  const fromEl = document.getElementById("rep-from");
  const toEl   = document.getElementById("rep-to");
  let from = fromEl?.value, to = toEl?.value;
  if (!from || !to) {
    const end = new Date(), start = new Date();
    start.setDate(start.getDate() - 30);
    from = from || localDateISO(start);
    to   = to   || localDateISO(end);
    if (fromEl) fromEl.value = from;
    if (toEl)   toEl.value   = to;
  }
  return { from, to };
}

// ── Main reports render ────────────────────────────────────────────────────────
export async function renderReports() {
  // Reports are admin-only server-side now (server/routes/reports.js) — this
  // function is called unconditionally by renderAll() on every login
  // (including staff), so without this guard a staff session would 403 on
  // getSalesByCashier() and crash the whole app's bootstrap.
  if (!isCurrentUserAdmin()) return;
  const { from, to } = parseRange();
  const sales = (await getSales({ from, to }))
    .filter(s => s.status !== "voided");
  setLastReportSales(sales);
  setLastReportRange({ from, to });
  const completed = sales.filter(s => s.status !== "return" && (s.status === "completed" || !s.status));

  const revenue    = sales.reduce((a, s) => a + s.total, 0);
  const allExp     = await getExpenses({ from, to });
  const expenseSum = allExp.reduce((a, e) => a + e.amount, 0);

  let cogs = 0;
  for (const s of completed) for (const l of s.lines) cogs += (l.costPrice || 0) * Math.max(0, l.qty);
  const chartRevenue = completed.reduce((a, s) => a + s.total, 0);
  const grossProfit = chartRevenue - cogs;
  const netProfit   = grossProfit - expenseSum;

  let statsCogs = 0;
  for (const s of sales) for (const l of s.lines) statsCogs += (l.costPrice || 0) * l.qty;
  const statsGross = revenue - statsCogs;
  const statsNet   = statsGross - expenseSum;

  const stats = document.getElementById("rep-stats");
  if (stats) stats.innerHTML = `
    <div class="stat"><div class="val">${completed.length}</div><div class="lbl">Sales</div></div>
    <div class="stat"><div class="val">${formatMoney(revenue, currency())}</div><div class="lbl">Revenue</div></div>
    <div class="stat"><div class="val">${formatMoney(statsCogs, currency())}</div><div class="lbl">COGS</div></div>
    <div class="stat"><div class="val">${formatMoney(statsGross, currency())}</div><div class="lbl">Gross profit</div></div>
    <div class="stat"><div class="val">${formatMoney(expenseSum, currency())}</div><div class="lbl">Expenses</div></div>
    <div class="stat"><div class="val">${formatMoney(statsNet, currency())}</div><div class="lbl">Net profit</div></div>`;

  const money = (v) => formatMoney(v, currency());

  // Daily revenue bars
  const dayMap = new Map();
  {
    const [fy, fm, fd] = from.split("-").map(Number);
    const [ty, tm, td] = to.split("-").map(Number);
    const cur = new Date(fy, fm - 1, fd);
    const end = new Date(ty, tm - 1, td);
    while (cur <= end) {
      const key = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, "0")}-${String(cur.getDate()).padStart(2, "0")}`;
      dayMap.set(key, 0);
      cur.setDate(cur.getDate() + 1);
    }
  }
  for (const s of completed) {
    const key = s.createdAtDate || (s.createdAt || "").slice(0, 10);
    if (dayMap.has(key)) dayMap.set(key, dayMap.get(key) + s.total);
  }
  const dailyItems = [...dayMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, value]) => ({
    label: date,
    short: date.slice(5),
    value,
  }));
  renderBarChart(document.getElementById("chart-revenue"), dailyItems, { formatValue: money });

  // Profit mix donut
  const profitSlices = [
    { label: "COGS", value: Math.max(0, cogs), color: getComputedStyle(document.documentElement).getPropertyValue("--warning").trim() || "#f5a623" },
    { label: "Expenses", value: Math.max(0, expenseSum), color: getComputedStyle(document.documentElement).getPropertyValue("--danger").trim() || "#f25656" },
    { label: "Net profit", value: Math.max(0, netProfit), color: getComputedStyle(document.documentElement).getPropertyValue("--success").trim() || "#3dd68c" },
  ];
  const mixSlices = netProfit >= 0
    ? profitSlices
    : [
        { label: "Revenue", value: Math.max(0, chartRevenue), color: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#4fa8ff" },
        { label: "COGS", value: Math.max(0, cogs), color: getComputedStyle(document.documentElement).getPropertyValue("--warning").trim() || "#f5a623" },
        { label: "Expenses", value: Math.max(0, expenseSum), color: getComputedStyle(document.documentElement).getPropertyValue("--danger").trim() || "#f25656" },
      ];
  renderDonutChart(document.getElementById("chart-profit"), mixSlices, {
    formatValue: money,
    centerLabel: money(netProfit),
    centerSub: "Net profit",
  });

  // Top products horizontal bars
  const map = new Map();
  for (const s of completed) {
    for (const l of s.lines) {
      if (l.qty <= 0) continue;
      const cur = map.get(l.productId) || { name: l.name, qty: 0, rev: 0, cogs: 0 };
      cur.qty  += l.qty;
      cur.rev  += l.lineTotal;
      cur.cogs += (l.costPrice || 0) * l.qty;
      map.set(l.productId, cur);
    }
  }
  const ranked = [...map.values()].sort((a, b) => b.rev - a.rev);
  renderHBarChart(
    document.getElementById("chart-top"),
    ranked.slice(0, 8).map(r => ({ label: r.name, value: r.rev })),
    { formatValue: money }
  );

  // Payment methods donut
  const payMap = new Map();
  for (const s of completed) {
    const m = (s.paymentMethod || "other").toLowerCase();
    payMap.set(m, (payMap.get(m) || 0) + s.total);
  }
  const payLabels = { cash: "Cash", card: "Card", mobile: "Mobile", other: "Other" };
  const paySlices = [...payMap.entries()]
    .map(([k, value]) => ({ label: payLabels[k] || k, value }))
    .sort((a, b) => b.value - a.value);
  renderDonutChart(document.getElementById("chart-payments"), paySlices, {
    formatValue: money,
    centerLabel: money(chartRevenue),
    centerSub: "Revenue",
  });

  // Sales table
  const salesBody = document.getElementById("rep-sales-body");
  if (salesBody) {
    salesBody.innerHTML = "";
    const slice = sales.slice(0, 50);
    if (!slice.length) {
      salesBody.innerHTML = '<tr><td colspan="6" class="empty-state">No sales in range.</td></tr>';
    } else {
      for (const s of slice) {
        const tr = document.createElement("tr");
        tr.className = "sale-row";
        tr.dataset.saleId = s.id;
        tr.title = "Click to view details";
        tr.innerHTML = `<td>${esc(s.invoiceNumber || s.id.slice(-8).toUpperCase())}</td>
          <td>${new Date(s.createdAt).toLocaleString()}</td>
          <td>${esc(s.createdByUsername || "—")}</td>
          <td>${formatMoney(s.total, currency())}</td>
          <td>${esc(s.paymentMethod)}${s.status === "return" ? ' <span class="badge badge-low">Return</span>' : ""}</td>
          <td></td>`;
        tr.addEventListener("click", () => showSaleDetail(s.id));
        salesBody.appendChild(tr);
      }
      if (sales.length > 50) {
        const tr = document.createElement("tr");
        tr.innerHTML = `<td colspan="6" class="muted text-center-sm">
          Showing 50 of ${sales.length} — narrow date range</td>`;
        salesBody.appendChild(tr);
      }
    }
  }

  const topBody = document.getElementById("rep-top-body");
  if (topBody) {
    topBody.innerHTML = "";
    const topRows = ranked.slice(0, 15);
    if (!topRows.length) {
      topBody.innerHTML = '<tr><td colspan="5" class="empty-state">No data.</td></tr>';
    } else {
      for (const r of topRows) {
        const margin = r.rev > 0 ? (((r.rev - r.cogs) / r.rev) * 100).toFixed(1) + "%" : "—";
        const tr = document.createElement("tr");
        tr.innerHTML = `<td>${esc(r.name)}</td><td class="num">${r.qty}</td>
          <td class="num">${formatMoney(r.rev, currency())}</td>
          <td class="num">${formatMoney(r.cogs, currency())}</td>
          <td class="num">${margin}</td>`;
        topBody.appendChild(tr);
      }
    }
  }

  const cashierBody = document.getElementById("rep-cashier-body");
  if (cashierBody) {
    const byCashier = await getSalesByCashier(from, to);
    cashierBody.innerHTML = "";
    if (!byCashier.length) {
      cashierBody.innerHTML = '<tr><td colspan="3" class="empty-state">No data.</td></tr>';
    } else {
      for (const row of byCashier) {
        const tr = document.createElement("tr");
        tr.innerHTML = `<td>${esc(row.username)}</td>
          <td class="num">${row.salesCount}</td>
          <td class="num">${formatMoney(row.revenue, currency())}</td>`;
        cashierBody.appendChild(tr);
      }
    }
  }
}

// ── Reorder report ─────────────────────────────────────────────────────────────
export async function renderReorderReport() {
  const body = document.getElementById("reorder-body");
  if (!body) return;
  const products = await getProducts();
  const low = products
    .filter(p => Number(p.quantity || 0) <= Number(p.reorderLevel || 0))
    .sort((a, b) => a.name.localeCompare(b.name));
  const suppliers = await getSuppliers();
  const supMap = Object.fromEntries(suppliers.map(s => [s.id, s.name]));

  body.innerHTML = "";
  if (!low.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty-state">Nothing is at or below reorder level.</td></tr>';
    return;
  }

  const groups = new Map();
  for (const p of low) {
    const names = (p.supplierIds || []).map(id => supMap[id]).filter(Boolean);
    const key = names.length ? [...new Set(names)].join(", ") : "No supplier assigned";
    if (!groups.has(key)) groups.set(key, []);
    const suggest = Math.max(Number(p.reorderLevel || 0) * 2 - Number(p.quantity || 0), 1);
    groups.get(key).push({ p, suggest });
  }
  const keys = [...groups.keys()].sort((a, b) =>
    a === "No supplier assigned" ? 1 : b === "No supplier assigned" ? -1 : a.localeCompare(b));
  for (const key of keys) {
    const trh = document.createElement("tr");
    trh.className = "reorder-supplier-row";
    trh.innerHTML = `<td colspan="5">${esc(key)}</td>`;
    body.appendChild(trh);
    for (const { p, suggest } of groups.get(key)) {
      const tr = document.createElement("tr");
      tr.innerHTML = `<td>${esc(p.sku)}</td><td>${esc(p.name)}</td>
        <td class="num">${p.quantity}</td>
        <td class="num">${p.reorderLevel}</td>
        <td class="num"><strong>${suggest}</strong></td>`;
      body.appendChild(tr);
    }
  }
}

// ── Sale detail modal ──────────────────────────────────────────────────────────
export async function showSaleDetail(saleId) {
  const s = await getSale(saleId).catch(() => null);
  if (!s) return;

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  const lineRows = (s.lines || []).map(l => `
      <tr>
        <td>${esc(l.name)}</td>
        <td class="num">${l.qty}</td>
        <td class="num">${formatMoney(l.unitPrice, currency())}</td>
        ${(l.returnedQty || 0) > 0 ? `<td class="num muted">${l.returnedQty} returned</td>` : "<td></td>"}
        <td class="num">${formatMoney(l.lineTotal, currency())}</td>
      </tr>`).join("");
  const voidedNote = s.status === "voided"
    ? `<p class="muted mt-half">Voided ${s.voidedAt ? new Date(s.voidedAt).toLocaleString() : ""}${s.voidReason ? ` — reason: ${esc(s.voidReason)}` : ""}</p>`
    : "";
  const hasReturned = (s.lines || []).some(l => (l.returnedQty || 0) > 0);

  // A return is stored as its own ledger row (never mutates the original
  // sale's stored total, so the invoice stays an accurate record of what was
  // originally sold) — so without this, the total shown here never reflects
  // a return and looks like the sale is still worth its full original amount.
  let returnedAmount = 0;
  if (hasReturned) {
    const returns = await getSales({ originalSaleId: s.id }).catch(() => []);
    returnedAmount = returns.reduce((a, r) => a + (r.total || 0), 0); // already negative
  }
  const netTotal = s.total + returnedAmount;

  overlay.innerHTML = `
    <div class="modal-box wide" role="dialog" aria-modal="true" aria-label="Sale detail">
      <p class="sale-total">
        ${esc(s.invoiceNumber || s.id.slice(-8).toUpperCase())} ${saleStatusBadgeUtil(s)}
      </p>
      <p class="muted m-0">
        ${new Date(s.createdAt).toLocaleString()} · ${esc(s.paymentMethod)} payment${s.createdByUsername ? ` · sold by ${esc(s.createdByUsername)}` : ""}</p>
      <div class="table-wrap sale-detail-wrap">
        <table class="data-table">
          <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Unit</th><th></th><th class="num">Total</th></tr></thead>
          <tbody>${lineRows}</tbody>
        </table>
      </div>
      <div class="totals">
        <div class="totals-row"><span>Subtotal</span><span>${formatMoney(s.subtotal, currency())}</span></div>
        ${s.discount > 0 ? `<div class="totals-row discount"><span>Discount</span><span>−${formatMoney(s.discount, currency())}</span></div>` : ""}
        ${s.tax > 0 ? `<div class="totals-row"><span>Tax</span><span>${formatMoney(s.tax, currency())}</span></div>` : ""}
        ${hasReturned ? `<div class="totals-row discount"><span>Returned</span><span>−${formatMoney(Math.abs(returnedAmount), currency())}</span></div>` : ""}
        <div class="totals-row grand"><span>Total${hasReturned ? " (net of returns)" : ""}</span><span>${formatMoney(netTotal, currency())}</span></div>
      </div>
      ${voidedNote}
      <div class="modal-actions sale-detail-actions">
        ${s.status === "completed" && !hasReturned ? `<button type="button" class="btn btn-danger" id="sale-detail-void">Void sale</button>` : ""}
        ${s.status === "completed" && hasReturned ? `<p class="muted m-0">This sale has returned items, so it can no longer be voided.</p>` : ""}
        <button type="button" class="btn btn-ghost" id="sale-detail-close">Close</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.body.classList.add("modal-open");
  const cleanup = () => { overlay.remove(); document.body.classList.remove("modal-open"); };
  trapModalFocus(overlay, cleanup);
  overlay.querySelector("#sale-detail-close").addEventListener("click", cleanup);
  overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(); });
  overlay.querySelector("#sale-detail-void")?.addEventListener("click", async () => {
    if (!(await requireAdmin("Voiding a sale"))) return;
    const reason = await promptModal(`Reason for voiding ${s.invoiceNumber || "this sale"}?`, { placeholder: "e.g. cashier error, customer cancelled…" });
    if (!reason) return;
    if (!await confirmModal(`Void ${s.invoiceNumber || "this sale"}? Stock will be restored and the sale excluded from reports.`)) return;
    try {
      await voidSale(s.id, reason);
      cleanup();
    } catch (err) {
      toast(err.message || "Could not void the sale.", "error");
    }
  });
}

// ── Void sale ──────────────────────────────────────────────────────────────────
// Validation, stock restoration, and the status transition all happen
// server-side (server/routes/sales.js) inside one atomic transaction.
export async function voidSale(saleId, reason) {
  await voidSaleApi(saleId, { reason });
  toast("Sale voided. Stock restored.", "success");
  await Promise.all([renderReports(), renderStatusBar(), renderCatalog(), renderStock()]);
}
