const { app, BrowserWindow, Menu, ipcMain, dialog, nativeImage, shell } = require("electron");
const path   = require("path");
const fs     = require("fs");
const crypto = require("crypto");

// ── Portable mode ─────────────────────────────────────────────────────────────
// When running as a portable .exe (electron-builder sets PORTABLE_EXECUTABLE_DIR),
// store all app data (IndexedDB, settings, auto-backup config) in a "SwiftPOS-Data"
// folder RIGHT NEXT TO the exe. Copying the exe + that folder = full data transfer.
if (process.env.PORTABLE_EXECUTABLE_DIR) {
  app.setPath("userData", path.join(process.env.PORTABLE_EXECUTABLE_DIR, "SwiftPOS-Data"));
}

let mainWindow;

// Paths the user explicitly approved via a native dialog this session.
// Only these paths may be passed to save-file / read-file.
const approvedPaths = new Set();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: "Swift POS",
    icon: path.join(__dirname, "build", "icon.png"),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false, // must be false to allow preload to use require
      preload: path.join(__dirname, "preload.js"),
    },
  });

  // TD-7: Content-Security-Policy — restrict to local resources only.
  // connect-src used to be 'none': every network call (payments included) was
  // proxied through this main process over IPC. Now the renderer is itself a
  // client of the Swift POS server (REST + WebSocket) at an admin-configured
  // LAN address that isn't known at build time, so connect-src has to allow
  // arbitrary http(s)/ws(s) hosts rather than a fixed origin. This is scoped
  // to the app's actual deployment (a trusted shop LAN), not the open internet.
  mainWindow.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src http: https: ws: wss:;"
        ],
      },
    });
  });

  // The renderer has no reason to ever navigate itself away from index.html —
  // the only links that point elsewhere are the developer's tel:/mailto:/
  // wa.me contact links (settings/login screen). Hand any such link to the
  // OS instead of either navigating this window away from the app or (for
  // target="_blank"/window.open) silently doing nothing, which is Electron's
  // default for an unhandled new-window request.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (e, url) => {
    if (url.startsWith("file://")) return;
    e.preventDefault();
    shell.openExternal(url);
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.loadFile(path.join(__dirname, "index.html"));
  mainWindow.on("closed", () => { mainWindow = null; });
}

// ── IPC handlers ──────────────────────────────────────────────────────────────

ipcMain.handle("show-save-dialog", async (_e, opts) => {
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, opts);
  if (!canceled && filePath) approvedPaths.add(filePath);
  return canceled ? null : filePath;
});

ipcMain.handle("show-open-dialog", async (_e, opts) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, opts);
  if (!canceled && filePaths[0]) approvedPaths.add(filePaths[0]);
  return canceled ? null : filePaths[0];
});

ipcMain.handle("save-file", async (_e, filePath, data) => {
  if (!approvedPaths.has(filePath)) return false;
  fs.writeFileSync(filePath, data, "utf8");
  return true;
});

ipcMain.handle("read-file", async (_e, filePath) => {
  if (!approvedPaths.has(filePath)) throw new Error("Unauthorized path");
  return fs.readFileSync(filePath, "utf8");
});

ipcMain.handle("get-app-version", () => app.getVersion());

// ── Error log (T-003) ────────────────────────────────────────────────────────
// Rotating plain-text log of renderer errors, stored in userData.
const ERROR_LOG_MAX_BYTES = 256 * 1024;
function errorLogPath() {
  return path.join(app.getPath("userData"), "error.log");
}
ipcMain.handle("append-error-log", (_e, line) => {
  try {
    const text = String(line ?? "").slice(0, 4000) + "\n";
    let existing = "";
    try { existing = fs.readFileSync(errorLogPath(), "utf8"); } catch { /* first write */ }
    let combined = existing + text;
    if (combined.length > ERROR_LOG_MAX_BYTES) {
      combined = combined.slice(Math.floor(combined.length / 2));
    }
    fs.writeFileSync(errorLogPath(), combined, "utf8");
    return true;
  } catch {
    return false;
  }
});

// ── Auto-backup ───────────────────────────────────────────────────────────────
// Config lives in app.getPath("userData") — main-process side only, never from renderer.
function autoBackupConfigPath() {
  return path.join(app.getPath("userData"), "autobackup.json");
}
function readAutoBackupConfig() {
  try { return JSON.parse(fs.readFileSync(autoBackupConfigPath(), "utf8")); } catch { return {}; }
}

ipcMain.handle("get-auto-backup-folder", () => readAutoBackupConfig().folder || null);

ipcMain.handle("set-auto-backup-folder", async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"],
    title: "Choose auto-backup folder",
  });
  if (canceled || !filePaths[0]) return null;
  fs.writeFileSync(autoBackupConfigPath(), JSON.stringify({ folder: filePaths[0] }), "utf8");
  return filePaths[0];
});

ipcMain.handle("clear-auto-backup-folder", () => {
  try { fs.writeFileSync(autoBackupConfigPath(), JSON.stringify({}), "utf8"); } catch { /* best-effort: folder may not exist */ }
  return true;
});

ipcMain.handle("auto-save-backup", async (_e, data) => {
  const cfg = readAutoBackupConfig();
  if (!cfg.folder) return { success: false };
  try {
    // T-022: rolling retention — keep today's file plus the last 6 days.
    const BACKUP_KEEP_DAYS = 7;
    const today = new Date().toISOString().slice(0, 10);
    const filePath = path.join(cfg.folder, `swift-pos-backup-${today}.json`);
    fs.writeFileSync(filePath, data, "utf8");

    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - BACKUP_KEEP_DAYS);
    const cutoffISO = cutoff.toISOString().slice(0, 10);
    let pruned = 0;
    for (const name of fs.readdirSync(cfg.folder)) {
      const m = /^swift-pos-backup-(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
      if (m && m[1] < cutoffISO) {
        try { fs.unlinkSync(path.join(cfg.folder, name)); pruned++; } catch { /* in use / permission */ }
      }
    }
    return { success: true, filePath, pruned };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ── Mobile money payments (MTN Mobile Money / Airtel Money) ────────────────────
// NOTE: payments are now centralized on the Swift POS server (server/routes/
// payments.js) — the renderer calls that instead of these handlers. Left in
// place as an unused fallback rather than removed in this pass.
function paymentConfigPath() {
  return path.join(app.getPath("userData"), "payments-config.json");
}
function readPaymentConfig() {
  try { return JSON.parse(fs.readFileSync(paymentConfigPath(), "utf8")); } catch { return {}; }
}
function writePaymentConfig(cfg) {
  fs.writeFileSync(paymentConfigPath(), JSON.stringify(cfg), "utf8");
}

ipcMain.handle("get-payment-config-status", () => {
  const cfg = readPaymentConfig();
  return {
    mtn:               Boolean(cfg.mtn?.subscriptionKey && cfg.mtn?.apiUser && cfg.mtn?.apiKey),
    mtnEnvironment:    cfg.mtn?.environment || "sandbox",
    airtel:            Boolean(cfg.airtel?.clientId && cfg.airtel?.clientSecret),
    airtelEnvironment: cfg.airtel?.environment || "sandbox",
  };
});

// fields: { environment, subscriptionKey, apiUser, apiKey } for mtn,
//         { environment, clientId, clientSecret } for airtel.
// Blank fields are left unchanged (write-only editing — never round-trips a
// saved secret back into the renderer).
ipcMain.handle("set-payment-config", (_e, provider, fields) => {
  if (provider !== "mtn" && provider !== "airtel") throw new Error("Unknown provider");
  const cfg = readPaymentConfig();
  const existing = cfg[provider] || {};
  const merged = { ...existing };
  for (const [k, v] of Object.entries(fields || {})) {
    if (v !== "" && v != null) merged[k] = v;
  }
  cfg[provider] = merged;
  writePaymentConfig(cfg);
  return true;
});

const MTN_BASE_URL    = { sandbox: "https://sandbox.momodeveloper.mtn.com", production: "https://proxy.momoapi.mtn.com" };
const AIRTEL_BASE_URL = { sandbox: "https://openapiuat.airtel.africa",      production: "https://openapi.airtel.africa" };

async function mtnGetToken(cfg) {
  const base = MTN_BASE_URL[cfg.environment] || MTN_BASE_URL.sandbox;
  const basic = Buffer.from(`${cfg.apiUser}:${cfg.apiKey}`).toString("base64");
  const res = await fetch(`${base}/collection/token/`, {
    method: "POST",
    headers: { "Ocp-Apim-Subscription-Key": cfg.subscriptionKey, "Authorization": `Basic ${basic}` },
  });
  if (!res.ok) throw new Error(`MTN auth failed (${res.status})`);
  const json = await res.json();
  return json.access_token;
}

// NOTE: field names/paths follow MTN's publicly documented Collection API
// (Request to Pay) shape as of this writing. Verify against the current
// MTN MoMo Developer Portal docs once real sandbox credentials are in hand —
// this is the one function to adjust if the real response shape differs.
async function mtnRequestToPay(cfg, phone, amount, externalId) {
  const base = MTN_BASE_URL[cfg.environment] || MTN_BASE_URL.sandbox;
  const token = await mtnGetToken(cfg);
  const referenceId = crypto.randomUUID();
  const res = await fetch(`${base}/collection/v1_0/requesttopay`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "X-Reference-Id": referenceId,
      "X-Target-Environment": cfg.environment === "production" ? (cfg.targetEnvironment || "mtnuganda") : "sandbox",
      "Ocp-Apim-Subscription-Key": cfg.subscriptionKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: String(amount),
      currency: "UGX",
      externalId,
      payer: { partyIdType: "MSISDN", partyId: phone },
      payerMessage: "Payment",
      payeeNote: "Payment",
    }),
  });
  if (!res.ok && res.status !== 202) throw new Error(`MTN request-to-pay failed (${res.status})`);
  return referenceId;
}

async function mtnCheckStatus(cfg, referenceId) {
  const base = MTN_BASE_URL[cfg.environment] || MTN_BASE_URL.sandbox;
  const token = await mtnGetToken(cfg);
  const res = await fetch(`${base}/collection/v1_0/requesttopay/${referenceId}`, {
    headers: {
      "Authorization": `Bearer ${token}`,
      "X-Target-Environment": cfg.environment === "production" ? (cfg.targetEnvironment || "mtnuganda") : "sandbox",
      "Ocp-Apim-Subscription-Key": cfg.subscriptionKey,
    },
  });
  if (!res.ok) throw new Error(`MTN status check failed (${res.status})`);
  const json = await res.json();
  return { status: json.status, raw: json };
}

async function airtelGetToken(cfg) {
  const base = AIRTEL_BASE_URL[cfg.environment] || AIRTEL_BASE_URL.sandbox;
  const res = await fetch(`${base}/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error(`Airtel auth failed (${res.status})`);
  const json = await res.json();
  return json.access_token;
}

// NOTE: same caveat as mtnRequestToPay — this follows Airtel Money's publicly
// documented Collections/Merchant Payment API shape. Verify against the
// current Airtel Money developer portal docs once real credentials exist.
async function airtelRequestToPay(cfg, phone, amount, externalId) {
  const base = AIRTEL_BASE_URL[cfg.environment] || AIRTEL_BASE_URL.sandbox;
  const token = await airtelGetToken(cfg);
  const localMsisdn = phone.startsWith("256") ? phone.slice(3) : phone;
  const res = await fetch(`${base}/merchant/v1/payments/`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Country": "UG",
      "X-Currency": "UGX",
    },
    body: JSON.stringify({
      reference: externalId,
      subscriber: { country: "UG", currency: "UGX", msisdn: localMsisdn },
      transaction: { amount, country: "UG", currency: "UGX", id: externalId },
    }),
  });
  if (!res.ok) throw new Error(`Airtel request-to-pay failed (${res.status})`);
  return externalId;
}

async function airtelCheckStatus(cfg, referenceId) {
  const base = AIRTEL_BASE_URL[cfg.environment] || AIRTEL_BASE_URL.sandbox;
  const token = await airtelGetToken(cfg);
  const res = await fetch(`${base}/standard/v1/payments/${referenceId}`, {
    headers: { "Authorization": `Bearer ${token}`, "X-Country": "UG", "X-Currency": "UGX" },
  });
  if (!res.ok) throw new Error(`Airtel status check failed (${res.status})`);
  const json = await res.json();
  const raw = json.data?.transaction?.status || "";
  const status = raw === "TA" ? "SUCCESSFUL" : raw === "TF" ? "FAILED" : "PENDING";
  return { status, raw: json };
}

ipcMain.handle("payments-request-to-pay", async (_e, provider, phone, amount, externalId) => {
  const cfg = readPaymentConfig()[provider];
  if (!cfg) return { ok: false, error: "Not configured. Add credentials in Settings → Payment integrations." };
  try {
    const referenceId = provider === "mtn"
      ? await mtnRequestToPay(cfg, phone, amount, externalId)
      : await airtelRequestToPay(cfg, phone, amount, externalId);
    return { ok: true, referenceId };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("payments-check-status", async (_e, provider, referenceId) => {
  const cfg = readPaymentConfig()[provider];
  if (!cfg) return { ok: false, error: "Not configured." };
  try {
    const result = provider === "mtn"
      ? await mtnCheckStatus(cfg, referenceId)
      : await airtelCheckStatus(cfg, referenceId);
    return { ok: true, ...result };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle("set-window-icon", (_e, dataUrl) => {
  if (!mainWindow) return;
  try {
    if (dataUrl) {
      const img = nativeImage.createFromDataURL(dataUrl);
      mainWindow.setIcon(img);
    } else {
      mainWindow.setIcon(null);
    }
  } catch { /* ignore unsupported format */ }
});

ipcMain.handle("print-receipt", async (_e, opts = {}) => {
  if (!mainWindow) return { success: false, error: "No window" };
  return new Promise(resolve => {
    mainWindow.webContents.print(
      { silent: opts.silent ?? false, printBackground: true, deviceName: opts.deviceName || "" },
      (success, errorType) => resolve({ success, errorType: errorType || null })
    );
  });
});

// ── Menu ──────────────────────────────────────────────────────────────────────

const menuTemplate = [
  { label: "File", submenu: [{ role: "quit", label: "Exit" }] },
  {
    label: "View",
    submenu: [
      { role: "reload" },
      { type: "separator" },
      { role: "togglefullscreen" },
      { type: "separator" },
      { role: "resetZoom" },
      { role: "zoomIn" },
      { role: "zoomOut" },
    ],
  },
];

// ── App lifecycle ─────────────────────────────────────────────────────────────

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => app.quit());
}
