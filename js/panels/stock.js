// js/panels/stock.js — Stock alerts, adjustments, purchase orders
import {
  getProducts, getProduct, formatMoney,
  getAdjustments, getPurchaseOrders, getSuppliers,
} from "../api-client.js";
import { paginate } from "../logic.js";
import { esc, renderPaginationControls } from "../ui-utils.js";
import { currency, paginationState } from "../state.js";

// This panel needs no cross-panel callbacks — init() exists only to satisfy
// the same init(callbacks) contract every other panel module exposes.
export function init() {}

// ── Stock alerts table ─────────────────────────────────────────────────────────
export async function renderStock() {
  const body = document.getElementById("stock-body");
  if (!body) return;
  const products = await getProducts();
  const low = products
    .filter(p => Number(p.quantity || 0) <= Number(p.reorderLevel || 0))
    .sort((a, b) => a.name.localeCompare(b.name));
  body.innerHTML = "";
  if (!low.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">All stock levels OK.</td></tr>';
    return;
  }
  for (const p of low) {
    const qty = Number(p.quantity) || 0;
    const outOfStock = qty <= 0;
    const pillClass  = outOfStock ? "out" : "low";
    const pillText   = outOfStock ? "Out of stock" : "Low stock";
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${esc(p.sku)}</td>
      <td>${esc(p.name)}</td>
      <td>${esc(p.category)}</td>
      <td class="num">${qty}</td>
      <td class="num">${p.reorderLevel}</td>
      <td>
        <span class="pcg-pill ${pillClass}">${pillText}</span>
        <button class="btn btn-sm btn-ghost" data-adj="${p.id}" title="Adjust stock">Adjust</button>
      </td>`;
    tr.querySelector("[data-adj]")?.addEventListener("click", () => openAdjForm(p.id));
    body.appendChild(tr);
  }
}

// ── Adjustment form ────────────────────────────────────────────────────────────
export async function openAdjForm(productId) {
  const p = await getProduct(productId).catch(() => null);
  if (!p) return;
  const card = document.getElementById("adj-card");
  if (!card) return;
  document.getElementById("adj-product-id").value = p.id;
  document.getElementById("adj-product-name").textContent = `${p.name} (${p.sku}) — current qty: ${p.quantity}`;
  document.getElementById("adj-delta").value = "";
  document.getElementById("adj-reason").value = "";
  document.getElementById("adj-note").value = "";
  card.hidden = false;
}

// ── Adjustment history ─────────────────────────────────────────────────────────
export async function renderAdjHistory(page = 1) {
  const body = document.getElementById("adj-history-body");
  if (!body) return;
  if (page != null) paginationState.adj = page;
  const allAdj = await getAdjustments(1000);
  body.innerHTML = "";
  if (!allAdj.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty-state">No adjustments yet.</td></tr>';
    renderPaginationControls(document.getElementById("adj-history-pagination"), { page: 1, totalPages: 1, total: 0 });
    return;
  }
  const products = await getProducts();
  const nameMap  = Object.fromEntries(products.map(p => [p.id, p.name]));
  const { items: adj, ...pg } = paginate(allAdj, paginationState.adj, 50);
  for (const a of adj) {
    const tr = document.createElement("tr");
    const sign = a.delta >= 0 ? "+" : "";
    tr.innerHTML = `<td>${esc(a.createdAt ? new Date(a.createdAt).toLocaleString() : "—")}</td>
      <td>${esc(nameMap[a.productId] || "—")}</td>
      <td class="num">${sign}${a.delta}</td>
      <td>${esc(a.reason)}</td>
      <td>${esc(a.note || "—")}</td>`;
    body.appendChild(tr);
  }
  renderPaginationControls(document.getElementById("adj-history-pagination"), pg, p => renderAdjHistory(p));
}

// ── Purchase order line ────────────────────────────────────────────────────────
export async function addPoLine() {
  const products = await getProducts();
  const host = document.getElementById("po-lines");
  const row  = document.createElement("div");
  row.className = "po-line";
  row.innerHTML = `
    <div class="po-main">
      <label>Product</label>
      <select class="po-product">
        <option value="">— select —</option>
        ${products.map(p => `<option value="${esc(p.id)}">${esc(p.sku)} — ${esc(p.name)}</option>`).join("")}
      </select>
    </div>
    <div><label>Qty</label><input type="number" class="po-qty" min="1" step="1" value="1" /></div>
    <div><label>Cost price</label><input type="number" class="po-cost" min="0" step="0.01" value="0" /></div>
    <div class="po-remove">
      <button type="button" class="btn btn-danger po-remove-line">✕</button>
    </div>`;
  row.querySelector(".po-remove-line").addEventListener("click", () => row.remove());
  host.appendChild(row);
}

// ── PO history ─────────────────────────────────────────────────────────────────
export async function renderPoHistory(page = 1) {
  const body = document.getElementById("po-history-body");
  if (!body) return;
  if (page != null) paginationState.po = page;
  const allPos    = await getPurchaseOrders(1000);
  const suppliers = await getSuppliers();
  const supMap    = Object.fromEntries(suppliers.map(s => [s.id, s.name]));
  body.innerHTML  = "";
  if (!allPos.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty-state">No stock-ins yet.</td></tr>';
    renderPaginationControls(document.getElementById("po-history-pagination"), { page: 1, totalPages: 1, total: 0 });
    return;
  }
  const { items: pos, ...pg } = paginate(allPos, paginationState.po, 20);
  for (const po of pos) {
    const totalCost = (po.lines || []).reduce((a, l) => a + l.costPrice * l.qty, 0);
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${esc(po.date)}</td><td>${esc(po.ref||"—")}</td>
      <td>${esc(supMap[po.supplierId] || "—")}</td>
      <td class="num">${(po.lines||[]).length}</td>
      <td class="num">${formatMoney(totalCost, currency())}</td>`;
    body.appendChild(tr);
  }
  renderPaginationControls(document.getElementById("po-history-pagination"), pg, p => renderPoHistory(p));
}
