// js/panels/returns.js — Returns panel: search, results, process
import {
  getSales, bulkGetSales, processReturnApi, formatMoney,
} from "../api-client.js";
import { computeReturnRefund, saleTaxRate, paginate } from "../logic.js";
import { esc, toast, confirmModal, renderPaginationControls } from "../ui-utils.js";
import { currency, paginationState } from "../state.js";

// ── Cross-panel callbacks (set by init) ────────────────────────────────────────
let renderStock, renderCatalog, renderReports, renderStatusBar;

export function init(callbacks) {
  renderStock = callbacks.renderStock;
  renderCatalog = callbacks.renderCatalog;
  renderReports = callbacks.renderReports;
  renderStatusBar = callbacks.renderStatusBar;
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function remainingOnLine(l) {
  return Math.max(0, (l.qty || 0) - (l.returnedQty || 0));
}

function fullyReturned(s) {
  return Array.isArray(s.lines) && s.lines.length > 0 &&
         s.lines.every(l => remainingOnLine(l) <= 0);
}

function isReturnableSale(s) {
  return s && s.status !== "voided" && s.status !== "return" && !fullyReturned(s);
}

// ── Search ─────────────────────────────────────────────────────────────────────
export async function findSalesForReturn(query) {
  const q = query.trim();
  if (!q) return [];

  let sales;
  if (/^\d{4}-\d{2}-\d{2}$/.test(q)) {
    sales = await getSales({ createdAtDate: q });
  } else {
    const upper = q.toUpperCase();
    sales = await getSales({ invoiceNumber: upper });
    if (!sales.length) {
      sales = await getSales({ invoiceNumberPrefix: q });
    }
    if (!sales.length && /^\d+$/.test(q)) {
      const padded = `INV-${q.padStart(5, "0")}`;
      sales = await getSales({ invoiceNumber: padded });
      if (!sales.length) {
        sales = await getSales({ invoiceNumberPrefix: `INV-${q}` });
      }
    }
  }

  return sales
    .filter(isReturnableSale)
    .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""))
    .slice(0, 10);
}

// ── Recent returns table ───────────────────────────────────────────────────────
export async function renderRecentReturns(page = 1) {
  const body = document.getElementById("recent-returns-tbody");
  if (!body) return;
  if (page != null) paginationState.returns = page;

  const allReturns = await getSales({ status: "return" });
  allReturns.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

  body.innerHTML = "";
  if (!allReturns.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">No returns yet.</td></tr>';
    renderPaginationControls(document.getElementById("recent-returns-pagination"), { page: 1, totalPages: 1, total: 0 });
    return;
  }

  const { items: returns, ...pg } = paginate(allReturns, paginationState.returns, 20);

  const origIds = [...new Set(returns.map(r => r.originalSaleId).filter(Boolean))];
  const originals = origIds.length ? await bulkGetSales(origIds) : [];
  const origMap = Object.fromEntries(
    originals.filter(Boolean).map(s => [s.id, s.invoiceNumber || s.id.slice(-8)])
  );

  for (const r of returns) {
    const tr = document.createElement("tr");
    const itemCount = (r.lines || []).reduce((n, l) => n + Math.abs(l.qty || 0), 0);
    tr.innerHTML = `
      <td>${esc(r.invoiceNumber || "—")}</td>
      <td>${esc(origMap[r.originalSaleId] || "—")}</td>
      <td>${esc(new Date(r.createdAt).toLocaleString())}</td>
      <td class="num">${formatMoney(Math.abs(r.total || 0), currency())}</td>
      <td>${esc(r.reason || "—")}</td>
      <td>${itemCount}</td>`;
    body.appendChild(tr);
  }
  renderPaginationControls(document.getElementById("recent-returns-pagination"), pg, p => renderRecentReturns(p));
}

// ── Return search results ──────────────────────────────────────────────────────
export async function renderReturnResults(sales) {
  const host = document.getElementById("ret-results");
  if (!host) return;
  host.innerHTML = "";
  if (!sales.length) { host.innerHTML = '<p class="muted">No matching sales found.</p>'; return; }
  for (const s of sales) {
    const card = document.createElement("div");
    card.className = "card";
    card.style.marginBottom = "0.5rem";

    // A prior partial return doesn't change s.total (the original sale row is
    // never mutated — see server/routes/sales.js's returns handler), so
    // without this a sale that's already been partly returned would still
    // display its full original amount here.
    const hasReturned = s.lines.some(l => (l.returnedQty || 0) > 0);
    let netTotal = s.total;
    if (hasReturned) {
      const returns = await getSales({ originalSaleId: s.id }).catch(() => []);
      netTotal = s.total + returns.reduce((a, r) => a + (r.total || 0), 0);
    }

    const rows = s.lines.map((l, i) => {
      const rem = remainingOnLine(l);
      if (rem <= 0) {
        return `<tr><td></td><td>${esc(l.name)}</td><td class="muted">sold ${l.qty} · fully returned</td><td></td></tr>`;
      }
      return `<tr>
        <td><input type="number" class="ret-line-qty" data-idx="${i}" min="0" max="${rem}" step="1" value="${rem}"
             aria-label="Quantity to return for ${esc(l.name)}" /></td>
        <td>${esc(l.name)}</td>
        <td>sold ${l.qty} · returnable ${rem}</td>
        <td>${formatMoney(l.lineTotal, currency())}</td>
      </tr>`;
    }).join("");
    card.innerHTML = `
      <p class="detail-note"><strong>${esc(s.invoiceNumber || s.id.slice(-8))}</strong>
        · ${new Date(s.createdAt).toLocaleString()} · ${formatMoney(netTotal, currency())}${hasReturned ? ' <span class="muted">(net of prior returns)</span>' : ""}</p>
      <div class="table-wrap">
      <table class="data-table"><thead><tr><th>Return qty</th><th>Item</th><th>Sold</th><th>Line total</th></tr></thead>
        <tbody>${rows}</tbody></table>
      </div>
      <button class="btn btn-danger mt-half" data-sale-id="${s.id}">Process return</button>`;
    card.querySelector("[data-sale-id]").addEventListener("click", async () => {
      const selections = [...card.querySelectorAll(".ret-line-qty")]
        .map(inp => ({ index: Number(inp.dataset.idx), qty: Math.floor(Number(inp.value) || 0) }))
        .filter(sel => sel.qty > 0);
      if (!selections.length) { toast("Select at least one line to return.", "error"); return; }
      for (const sel of selections) {
        const line = s.lines[sel.index];
        if (sel.qty > remainingOnLine(line)) {
          toast(`Only ${remainingOnLine(line)} unit(s) of ${line.name} can be returned.`, "error");
          return;
        }
      }

      const rate = saleTaxRate(s);
      const { refundTotal } = computeReturnRefund(s.lines, selections, rate);
      const itemCount = selections.reduce((n, x) => n + x.qty, 0);
      if (!await confirmModal(`Process return of ${itemCount} item(s) for ${formatMoney(refundTotal, currency())} and restock them?`)) return;
      const refund = await processReturn(s, selections);
      if (refund === null) return;
      host.innerHTML = `<div class="card" style="padding:1rem">
        <p class="detail-ok">Return processed.</p>
        <p class="detail-amount">Refund: ${formatMoney(refund, currency())}</p>
        <p class="muted detail-muted">Restocked items are back in inventory. The original invoice now reflects the returned quantities.</p>
      </div>`;
      await renderRecentReturns();
    });
    host.appendChild(card);
  }
}

// ── Process return ─────────────────────────────────────────────────────────────
// All the validation, invoice allocation, original-line reconciliation and
// restocking now happens server-side (server/routes/sales.js) inside one
// atomic transaction — this just calls it and reports the result.
export async function processReturn(sale, selections) {
  let returnSale;
  try {
    returnSale = await processReturnApi(sale.id, { selections });
  } catch (err) {
    toast(err.message || "Could not process the return.", "error");
    return null;
  }

  await Promise.all([renderStock(), renderCatalog(), renderReports(), renderRecentReturns(), renderStatusBar()]);
  const refund = Math.abs(returnSale.total || 0);
  toast(`Return processed. Refund: ${formatMoney(refund, currency())}`, "success");
  return refund;
}
