// js/ui-utils.js — T-061: shared UI utilities extracted from app.js
// Pure DOM helpers used across all panels. No business logic.

// ── HTML escape ────────────────────────────────────────────────────────────────
export function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── Toast notifications ────────────────────────────────────────────────────────
export function toast(msg, type = "info", duration = 3000) {
  const icons = { success: "✓", error: "✕", info: "ℹ" };
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = `<span>${icons[type] || "ℹ"}</span><span>${esc(msg)}</span>`;
  document.getElementById("toast-container")?.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

// ── Modal focus trap ───────────────────────────────────────────────────────────
export function trapModalFocus(overlay, onEscape) {
  const focusables = () =>
    [...overlay.querySelectorAll("button, input, select, textarea, a[href]")].filter(el => !el.disabled);
  const first = focusables()[0];
  if (first) first.focus();
  else overlay.querySelector(".modal-box")?.setAttribute("tabindex", "-1");
  overlay.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); onEscape?.(); return; }
    if (e.key !== "Tab") return;
    const els = focusables();
    if (!els.length) return;
    const idx = els.indexOf(document.activeElement);
    if (e.shiftKey && (idx <= 0)) { e.preventDefault(); els[els.length - 1].focus(); }
    else if (!e.shiftKey && idx === els.length - 1) { e.preventDefault(); els[0].focus(); }
  });
}

// ── Confirm modal ──────────────────────────────────────────────────────────────
export function confirmModal(message) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <p class="modal-msg">${esc(message)}</p>
        <div class="modal-actions">
          <button class="btn btn-danger" id="modal-ok">Confirm</button>
          <button class="btn btn-ghost" id="modal-cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const cleanup = (result) => { overlay.remove(); document.body.classList.remove("modal-open"); resolve(result); };
    document.body.classList.add("modal-open");
    trapModalFocus(overlay, () => cleanup(false));
    overlay.querySelector("#modal-ok").addEventListener("click",     () => cleanup(true));
    overlay.querySelector("#modal-cancel").addEventListener("click", () => cleanup(false));
    overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(false); });
  });
}

// ── Multi-choice modal ─────────────────────────────────────────────────────────
export function choiceModal(message, options) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    const btns = options.map(o =>
      `<button type="button" class="btn ${o.className || ""}" data-choice="${esc(o.value)}">${esc(o.label)}</button>`).join("");
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <p class="modal-msg">${esc(message)}</p>
        <div class="modal-actions">
          ${btns}
          <button type="button" class="btn btn-ghost" data-choice="__cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add("modal-open");
    const cleanup = (result) => { overlay.remove(); document.body.classList.remove("modal-open"); resolve(result); };
    trapModalFocus(overlay, () => cleanup(null));
    overlay.querySelectorAll("[data-choice]").forEach(btn =>
      btn.addEventListener("click", () =>
        cleanup(btn.dataset.choice === "__cancel" ? null : btn.dataset.choice)));
    overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(null); });
  });
}

// ── Text prompt modal ──────────────────────────────────────────────────────────
export function promptModal(message, { placeholder = "", maxlength = 200 } = {}) {
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.innerHTML = `
      <div class="modal-box" role="dialog" aria-modal="true">
        <p class="modal-msg">${esc(message)}</p>
        <input type="text" id="modal-prompt-input" class="modal-input" placeholder="${esc(placeholder)}" maxlength="${maxlength}" />
        <div class="modal-actions">
          <button type="button" class="btn btn-primary" id="modal-ok">Confirm</button>
          <button type="button" class="btn btn-ghost" id="modal-cancel">Cancel</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add("modal-open");
    const input = overlay.querySelector("#modal-prompt-input");
    input.focus();
    const cleanup = (result) => { overlay.remove(); document.body.classList.remove("modal-open"); resolve(result); };
    trapModalFocus(overlay, () => cleanup(null));
    overlay.querySelector("#modal-ok").addEventListener("click", () => cleanup(input.value.trim()));
    overlay.querySelector("#modal-cancel").addEventListener("click", () => cleanup(null));
    input.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); cleanup(input.value.trim()); }
      if (e.key === "Escape") cleanup(null);
    });
    overlay.addEventListener("click", e => { if (e.target === overlay) cleanup(null); });
  });
}

// ── Collapsible cards ──────────────────────────────────────────────────────────
export function wireCollapsibles() {
  document.querySelectorAll(".card-header[id$='-toggle']").forEach(header => {
    const bodyId = header.id.replace("-toggle", "-body");
    const body   = document.getElementById(bodyId);
    if (!body) return;
    header.addEventListener("click", () => {
      const collapsed = body.classList.toggle("collapsed");
      header.classList.toggle("collapsed", collapsed);
    });
  });
}

// ── Pagination controls ────────────────────────────────────────────────────────
export function renderPaginationControls(container, { page, totalPages, total }, onPageChange) {
  if (!container) return;
  container.innerHTML = "";
  if (totalPages <= 1) return;

  const btn = (label, pg, active = false, disabled = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (active) b.classList.add("pg-active");
    b.disabled = disabled;
    b.addEventListener("click", () => { if (!disabled && pg !== page) onPageChange(pg); });
    return b;
  };

  container.appendChild(btn("«", 1, false, page <= 1));
  container.appendChild(btn("‹", page - 1, false, page <= 1));

  const rangeStart = Math.max(1, page - 2);
  const rangeEnd   = Math.min(totalPages, rangeStart + 4);
  for (let i = rangeStart; i <= rangeEnd; i++) {
    container.appendChild(btn(String(i), i, i === page));
  }

  container.appendChild(btn("›", page + 1, false, page >= totalPages));
  container.appendChild(btn("»", totalPages, false, page >= totalPages));

  const info = document.createElement("span");
  info.className = "pg-info";
  info.textContent = `${total} item${total === 1 ? "" : "s"}`;
  container.appendChild(info);
}

// ── Image helpers ──────────────────────────────────────────────────────────────
export function safeProductImageSrc(url) {
  if (!url || typeof url !== "string") return null;
  if (!url.startsWith("data:image/")) return null;
  return url;
}

export function productThumbHtml(dataUrl, extraClass = "") {
  const src = safeProductImageSrc(dataUrl);
  if (!src) return `<span class="product-no-img">${extraClass ? "" : "📦"}</span>`;
  return `<img class="product-thumb ${extraClass}" src="${src}" alt="" loading="lazy" />`;
}

export function renderProductImagePreview(dataUrl) {
  const wrap = document.getElementById("pf-image-preview");
  if (!wrap) return;
  const src = safeProductImageSrc(dataUrl);
  wrap.innerHTML = src
    ? `<img src="${src}" alt="Product image" style="max-width:100%;max-height:120px;border-radius:6px" />`
    : `<span class="product-no-img">No image</span>`;
}

export function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// ── CSV helpers ────────────────────────────────────────────────────────────────
export function csvEscape(v) {
  const s = String(v ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function parseCsvLine(line) {
  const result = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else current += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ",") { result.push(current); current = ""; }
      else current += ch;
    }
  }
  result.push(current);
  return result;
}

// ── Status bar ─────────────────────────────────────────────────────────────────
export function saleStatusBadge(s) {
  if (s.status === "return") return `<span class="badge badge-return">Return</span>`;
  if (s.status === "voided") return `<span class="badge badge-void">Voided</span>`;
  return "";
}
