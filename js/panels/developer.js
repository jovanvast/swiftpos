// js/panels/developer.js — developer-only diagnostics, sales overview,
// system controls, and user support (password resets for locked-out
// accounts). Hidden from everyone but the developer role (see
// isCurrentUserDeveloper() in ../auth.js and applyRoleGating() in ../app.js).
import {
  getDeveloperDiagnostics, getDeveloperLogs, restartServerApi,
  exportBackupApi, getReportSummary, formatMoney, todayISODate,
} from "../api-client.js";
import { listUsers, resetUserPassword } from "../auth.js";
import { esc, toast, confirmModal, promptModal } from "../ui-utils.js";
import { currency } from "../state.js";
import { localDateISO } from "../logic.js";

function formatBytes(n) {
  if (n === null || n === undefined) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUptime(seconds) {
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  return `${h}h ${m}m ${s}s`;
}

async function renderDiagnostics() {
  const host = document.getElementById("dev-diagnostics-stats");
  if (!host) return;
  try {
    const d = await getDeveloperDiagnostics();
    host.innerHTML = `
      <div class="stat"><div class="val">${formatUptime(d.uptimeSeconds)}</div><div class="lbl">Uptime</div></div>
      <div class="stat"><div class="val">${esc(d.nodeVersion)}</div><div class="lbl">Node</div></div>
      <div class="stat"><div class="val">${formatBytes(d.memory?.rss)}</div><div class="lbl">Memory (RSS)</div></div>
      <div class="stat"><div class="val">${formatBytes(d.dbSizeBytes)}</div><div class="lbl">Database size</div></div>
      <div class="stat"><div class="val">${d.counts?.products ?? "—"}</div><div class="lbl">Products</div></div>
      <div class="stat"><div class="val">${d.counts?.sales ?? "—"}</div><div class="lbl">Sales</div></div>
      <div class="stat"><div class="val">${d.counts?.customers ?? "—"}</div><div class="lbl">Customers</div></div>
      <div class="stat"><div class="val">${d.counts?.users ?? "—"}</div><div class="lbl">Users</div></div>`;
  } catch (err) {
    host.innerHTML = `<p class="muted m-0">Could not load diagnostics: ${esc(err.message || String(err))}</p>`;
  }
}

async function renderSalesOverview() {
  const host = document.getElementById("dev-sales-stats");
  if (!host) return;
  try {
    const today = todayISODate();
    const weekAgo = localDateISO(new Date(Date.now() - 6 * 24 * 60 * 60 * 1000));
    const [todaySummary, weekSummary] = await Promise.all([
      getReportSummary(today, today),
      getReportSummary(weekAgo, today),
    ]);
    const money = v => formatMoney(v, currency());
    host.innerHTML = `
      <div class="stat"><div class="val">${todaySummary.salesCount}</div><div class="lbl">Sales today</div></div>
      <div class="stat"><div class="val">${money(todaySummary.revenue)}</div><div class="lbl">Revenue today</div></div>
      <div class="stat"><div class="val">${weekSummary.salesCount}</div><div class="lbl">Sales (7 days)</div></div>
      <div class="stat"><div class="val">${money(weekSummary.revenue)}</div><div class="lbl">Revenue (7 days)</div></div>`;
  } catch (err) {
    host.innerHTML = `<p class="muted m-0">Could not load sales overview: ${esc(err.message || String(err))}</p>`;
  }
}

async function renderErrorLog() {
  const host = document.getElementById("dev-error-log");
  if (!host) return;
  try {
    const logs = await getDeveloperLogs();
    if (!logs.length) {
      host.innerHTML = `<p class="muted m-0">No errors recorded since the server last started.</p>`;
      return;
    }
    host.innerHTML = `<div class="table-wrap"><table class="data-table"><thead><tr>
        <th>Time</th><th>Source</th><th>Message</th>
      </tr></thead><tbody>${logs.slice(0, 50).map(e => `
        <tr>
          <td>${esc(new Date(e.timestamp).toLocaleString())}</td>
          <td><span class="badge badge-muted">${esc(e.source)}</span></td>
          <td>${esc(e.method ? `${e.method} ${e.path} — ` : "")}${esc(e.message)}</td>
        </tr>`).join("")}</tbody></table></div>`;
  } catch (err) {
    host.innerHTML = `<p class="muted m-0">Could not load error log: ${esc(err.message || String(err))}</p>`;
  }
}

async function renderUserSupport() {
  const host = document.getElementById("dev-users-body");
  if (!host) return;
  try {
    const users = await listUsers();
    host.innerHTML = users.map(u => `
      <tr>
        <td>${esc(u.username)}</td>
        <td><span class="badge badge-muted">${esc(u.role)}</span></td>
        <td class="col-actions">
          <button type="button" class="btn btn-sm" data-reset-user="${u.id}" data-username="${esc(u.username)}">
            <svg class="icon"><use href="#ic-unlock"/></svg> Reset password
          </button>
        </td>
      </tr>`).join("");

    host.querySelectorAll("[data-reset-user]").forEach(btn => {
      btn.addEventListener("click", async () => {
        const userId = btn.dataset.resetUser;
        const username = btn.dataset.username;
        const newPassword = await promptModal(`New temporary password for "${username}":`, { placeholder: "at least 8 characters" });
        if (!newPassword) return;
        try {
          await resetUserPassword(userId, newPassword);
          await confirmModal(`Password for "${username}" has been reset to "${newPassword}" — share this with them securely. They'll be asked to set a new one on next sign-in.`);
          toast(`Password reset for "${username}".`, "success");
        } catch (err) {
          toast(err.message || "Could not reset password.", "error");
        }
      });
    });
  } catch (err) {
    host.innerHTML = `<tr><td colspan="3" class="muted">Could not load users: ${esc(err.message || String(err))}</td></tr>`;
  }
}

async function handleRestart() {
  if (!await confirmModal("Restart the Swift POS server now? Every connected till will briefly lose connection while it comes back up.")) return;
  try {
    await restartServerApi();
    toast("Restarting — reconnecting shortly…", "info", 6000);
  } catch (err) {
    // A restart legitimately drops the connection mid-response on some
    // platforms — treat a network-level failure right after calling it as
    // expected rather than a real error.
    if (err.offline) {
      toast("Restarting — reconnecting shortly…", "info", 6000);
      return;
    }
    toast(err.message || "Could not restart the server.", "error");
  }
}

async function handleDownloadBackup() {
  try {
    const data = await exportBackupApi();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `swiftpos-backup-${todayISODate()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    toast(err.message || "Could not download backup.", "error");
  }
}

let wired = false;
function wireDeveloperEvents() {
  if (wired) return;
  wired = true;
  document.getElementById("dev-refresh-btn")?.addEventListener("click", () => renderDeveloperPanel());
  document.getElementById("dev-restart-btn")?.addEventListener("click", handleRestart);
  document.getElementById("dev-download-backup-btn")?.addEventListener("click", handleDownloadBackup);
}

export async function renderDeveloperPanel() {
  wireDeveloperEvents();
  await Promise.all([renderDiagnostics(), renderSalesOverview(), renderErrorLog(), renderUserSupport()]);
}
