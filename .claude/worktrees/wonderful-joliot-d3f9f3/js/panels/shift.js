// js/panels/shift.js — cash-drawer shift open/close (T-090) and the X/Z
// reconciliation shown immediately on close (T-091). This is a CLIENT-SIDE
// gate on cash checkout only (same precedent as the wsIsConnected() check in
// checkout.js) — not enforced server-side, so it doesn't change behavior for
// existing card/mobile-money/credit sales or break anything that predates
// shifts. See IMPLEMENTATION_BACKLOG.md T-090 for the tradeoff note.
import { getCurrentShift, openShift, closeShift, formatMoney } from "../api-client.js";
import { toast, promptModal, trapModalFocus } from "../ui-utils.js";
import { currency } from "../state.js";

let currentShift = null;

export function getOpenShift() {
  return currentShift;
}

export async function refreshShiftButton() {
  currentShift = await getCurrentShift().catch(() => null);
  const label = document.getElementById("btn-shift-label");
  if (!label) return;
  label.textContent = currentShift
    ? `End shift (float ${formatMoney(currentShift.openingFloat, currency())})`
    : "Start shift";
}

function showShiftResult(result) {
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  const over = result.variance < 0;
  overlay.innerHTML = `
    <div class="modal-box" role="dialog" aria-modal="true" aria-label="Shift closed">
      <p class="sale-total">Shift closed</p>
      <div class="totals mt-half">
        <div class="totals-row"><span>Expected cash</span><span>${formatMoney(result.expectedCash, currency())}</span></div>
        <div class="totals-row"><span>Counted cash</span><span>${formatMoney(result.closingCounted, currency())}</span></div>
        <div class="totals-row grand"${over ? ' style="color:var(--danger, #c0392b)"' : ""}>
          <span>${over ? "Short" : "Over"}</span><span>${formatMoney(Math.abs(result.variance), currency())}</span>
        </div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-primary" id="shift-result-close">Close</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  document.body.classList.add("modal-open");
  const cleanup = () => { overlay.remove(); document.body.classList.remove("modal-open"); };
  trapModalFocus(overlay, cleanup);
  overlay.querySelector("#shift-result-close").addEventListener("click", cleanup);
  overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(); });
}

export function wireShiftControl() {
  document.getElementById("btn-shift")?.addEventListener("click", async () => {
    if (!currentShift) {
      const raw = await promptModal("Starting cash float in the drawer?", { placeholder: "e.g. 50000" });
      if (raw === null) return;
      const openingFloat = Number(raw) || 0;
      try {
        currentShift = await openShift(openingFloat);
      } catch (err) {
        toast(err.message || "Could not start the shift.", "error");
        return;
      }
      toast("Shift started.", "success");
      await refreshShiftButton();
      return;
    }

    const raw = await promptModal("Counted cash in the drawer now?", { placeholder: "e.g. 320000" });
    if (raw === null) return;
    const closingCounted = Number(raw);
    if (!(closingCounted >= 0)) { toast("Enter a valid amount.", "error"); return; }
    let result;
    try {
      result = await closeShift(currentShift.id, closingCounted);
    } catch (err) {
      toast(err.message || "Could not close the shift.", "error");
      return;
    }
    currentShift = null;
    await refreshShiftButton();
    showShiftResult(result);
  });
}
