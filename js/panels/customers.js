// js/panels/customers.js — Customer directory + credit sales (accounts
// receivable). A customer's balance is always fetched from the server (it's
// derived there from sales + payments, never cached client-side) so it can
// never drift from what the ledger actually says.
import {
  getCustomers, getCustomer, createCustomer, updateCustomer, deleteCustomer,
  recordCustomerPayment, formatMoney,
} from "../api-client.js";
import { esc, toast, confirmModal, promptModal, trapModalFocus } from "../ui-utils.js";
import { currency } from "../state.js";
import { requireAdmin } from "../auth-utils.js";

// ── Customer list ──────────────────────────────────────────────────────────────
export async function renderCustomers() {
  const body = document.getElementById("customers-body");
  if (!body) return;
  const customers = await getCustomers();
  body.innerHTML = "";
  if (!customers.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty-state">No customers yet.</td></tr>';
    return;
  }
  for (const c of customers) {
    const over = c.creditLimit > 0 && c.balance > c.creditLimit;
    const tr = document.createElement("tr");
    tr.className = "sale-row";
    tr.innerHTML = `
      <td>${esc(c.name)}</td>
      <td>${esc(c.phone || "—")}</td>
      <td class="num">${formatMoney(c.creditLimit, currency())}</td>
      <td class="num">${formatMoney(c.totalPaid || 0, currency())}</td>
      <td class="num"${over ? ' style="color:var(--danger, #c0392b);font-weight:600"' : ""}>${formatMoney(c.balance, currency())}</td>
      <td class="col-actions">
        <div class="table-actions">
          <button type="button" class="btn btn-sm" data-edit-cust="${c.id}" title="Edit customer">
            <svg class="icon"><use href="#ic-edit"/></svg> Edit
          </button>
          <button type="button" class="btn btn-sm btn-danger" data-del-cust="${c.id}" title="Delete customer">
            <svg class="icon"><use href="#ic-trash"/></svg> Delete
          </button>
        </div>
      </td>`;
    tr.addEventListener("click", e => {
      if (e.target.closest("[data-edit-cust],[data-del-cust]")) return;
      showCustomerDetail(c.id);
    });
    tr.querySelector("[data-edit-cust]").addEventListener("click", async e => {
      e.stopPropagation();
      if (!(await requireAdmin("Editing customers"))) return;
      startEditCustomer(c);
    });
    tr.querySelector("[data-del-cust]").addEventListener("click", async e => {
      e.stopPropagation();
      if (!(await requireAdmin("Deleting customers"))) return;
      if (!await confirmModal(`Delete customer "${c.name}"?`)) return;
      try {
        await deleteCustomer(c.id);
      } catch (err) {
        toast(err.message || "Could not delete customer.", "error");
        return;
      }
      await renderCustomers();
      await fillCustomerSelect();
      toast("Customer deleted.", "success");
    });
    body.appendChild(tr);
  }
}

// ── Customer select (POS credit-sale picker) ──────────────────────────────────
export async function fillCustomerSelect() {
  const customers = await getCustomers();
  for (const sel of document.querySelectorAll(".customer-select")) {
    const prev = sel.value;
    sel.innerHTML = '<option value="">Select customer…</option>' +
      customers.map(c => `<option value="${esc(c.id)}">${esc(c.name)} — ${formatMoney(c.balance, currency())} owed</option>`).join("");
    if (prev && customers.some(c => c.id === prev)) sel.value = prev;
  }
}

// ── Add / edit customer form ───────────────────────────────────────────────────
export function startEditCustomer(c) {
  document.getElementById("customer-edit-id").value = c.id;
  document.getElementById("cf-name").value = c.name || "";
  document.getElementById("cf-phone").value = c.phone || "";
  document.getElementById("cf-address").value = c.address || "";
  document.getElementById("cf-credit-limit").value = c.creditLimit ?? 0;
  document.getElementById("customer-form-body")?.classList.remove("collapsed");
  document.getElementById("customer-form-toggle")?.classList.remove("collapsed");
  document.getElementById("cf-name")?.focus();
}

function resetCustomerForm(form) {
  form.reset();
  document.getElementById("customer-edit-id").value = "";
}

export function wireCustomerForm() {
  document.getElementById("customer-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    if (!(await requireAdmin("Managing customers"))) return;
    const editId = document.getElementById("customer-edit-id").value;
    const name = document.getElementById("cf-name").value.trim();
    const phone = document.getElementById("cf-phone").value.trim();
    const address = document.getElementById("cf-address").value.trim();
    const creditLimit = Number(document.getElementById("cf-credit-limit").value) || 0;
    if (!name) { toast("Customer name is required.", "error"); return; }
    try {
      if (editId) await updateCustomer(editId, { name, phone, address, creditLimit });
      else await createCustomer({ name, phone, address, creditLimit });
    } catch (err) {
      toast(err.message || "Could not save customer.", "error");
      return;
    }
    resetCustomerForm(e.target);
    await renderCustomers();
    await fillCustomerSelect();
    toast(editId ? "Customer updated." : "Customer saved.", "success");
  });
}

// ── Customer detail modal (balance, sales & payment history) ─────────────────
export async function showCustomerDetail(customerId) {
  const c = await getCustomer(customerId).catch(() => null);
  if (!c) return;

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  const over = c.creditLimit > 0 && c.balance > c.creditLimit;

  const saleRows = c.sales.length
    ? c.sales.map(s => `
        <tr>
          <td>${esc(s.invoiceNumber || s.id.slice(-8))}</td>
          <td>${new Date(s.createdAt).toLocaleDateString()}</td>
          <td>${esc(s.status)}</td>
          <td class="num">${formatMoney(s.total, currency())}</td>
        </tr>`).join("")
    : '<tr><td colspan="4" class="empty-state">No sales yet.</td></tr>';

  const paymentRows = c.payments.length
    ? c.payments.map(p => `
        <tr>
          <td>${new Date(p.createdAt).toLocaleDateString()}</td>
          <td>${esc(p.method || "—")}</td>
          <td class="num">${formatMoney(p.amount, currency())}</td>
        </tr>`).join("")
    : '<tr><td colspan="3" class="empty-state">No payments recorded.</td></tr>';

  overlay.innerHTML = `
    <div class="modal-box wide" role="dialog" aria-modal="true" aria-label="Customer detail">
      <p class="sale-total">${esc(c.name)}</p>
      <p class="muted m-0">${esc(c.phone || "No phone")}${c.address ? " · " + esc(c.address) : ""}</p>
      <div class="totals mt-half">
        <div class="totals-row"><span>Credit limit</span><span>${formatMoney(c.creditLimit, currency())}</span></div>
        <div class="totals-row"><span>Total paid</span><span>${formatMoney(c.totalPaid || 0, currency())}</span></div>
        <div class="totals-row grand"${over ? ' style="color:var(--danger, #c0392b)"' : ""}>
          <span>Outstanding balance</span><span>${formatMoney(c.balance, currency())}</span>
        </div>
      </div>
      <h3 class="mt-half">Sales</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Invoice</th><th>Date</th><th>Status</th><th class="num">Total</th></tr></thead>
          <tbody>${saleRows}</tbody>
        </table>
      </div>
      <h3 class="mt-half">Payments</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Date</th><th>Method</th><th class="num">Amount</th></tr></thead>
          <tbody>${paymentRows}</tbody>
        </table>
      </div>
      <div class="modal-actions sale-detail-actions">
        <button type="button" class="btn btn-primary" id="cust-detail-pay">Record payment</button>
        <button type="button" class="btn btn-ghost" id="cust-detail-close">Close</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.body.classList.add("modal-open");
  const cleanup = () => { overlay.remove(); document.body.classList.remove("modal-open"); };
  trapModalFocus(overlay, cleanup);
  overlay.querySelector("#cust-detail-close").addEventListener("click", cleanup);
  overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(); });
  overlay.querySelector("#cust-detail-pay").addEventListener("click", async () => {
    const raw = await promptModal(`Payment amount from ${c.name}?`, { placeholder: `e.g. ${c.balance > 0 ? c.balance : "50"}` });
    if (raw === null) return;
    const amount = Number(raw);
    if (!(amount > 0)) { toast("Enter a valid payment amount.", "error"); return; }
    try {
      await recordCustomerPayment(c.id, { amount, method: "cash" });
    } catch (err) {
      toast(err.message || "Could not record payment.", "error");
      return;
    }
    toast("Payment recorded.", "success");
    cleanup();
    await renderCustomers();
    await fillCustomerSelect();
  });
}
