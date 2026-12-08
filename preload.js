// preload.js — contextBridge IPC bridge (renderer ↔ main)
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  // Dev-only login bypass — active only when VASTPOS_DEV_SKIP_LOGIN=1 is set
  // in the environment that launches Electron. Never on in a normal/packaged run.
  devSkipLogin:         process.env.VASTPOS_DEV_SKIP_LOGIN === "1",
  showSaveDialog:       (opts) => ipcRenderer.invoke("show-save-dialog", opts),
  showOpenDialog:       (opts) => ipcRenderer.invoke("show-open-dialog", opts),
  saveFile:             (filePath, data) => ipcRenderer.invoke("save-file", filePath, data),
  readFile:             (filePath) => ipcRenderer.invoke("read-file", filePath),
  getAppVersion:        () => ipcRenderer.invoke("get-app-version"),
  appendErrorLog:       (line) => ipcRenderer.invoke("append-error-log", line),
  printReceipt:         (opts) => ipcRenderer.invoke("print-receipt", opts),
  getAutoBackupFolder:  () => ipcRenderer.invoke("get-auto-backup-folder"),
  setAutoBackupFolder:  () => ipcRenderer.invoke("set-auto-backup-folder"),
  clearAutoBackupFolder:() => ipcRenderer.invoke("clear-auto-backup-folder"),
  autoSaveBackup:       (data) => ipcRenderer.invoke("auto-save-backup", data),
  setWindowIcon:        (dataUrl) => ipcRenderer.invoke("set-window-icon", dataUrl),
  getPaymentConfigStatus: () => ipcRenderer.invoke("get-payment-config-status"),
  setPaymentConfig:       (provider, fields) => ipcRenderer.invoke("set-payment-config", provider, fields),
  requestToPay:           (provider, phone, amount, externalId) => ipcRenderer.invoke("payments-request-to-pay", provider, phone, amount, externalId),
  checkPaymentStatus:     (provider, referenceId) => ipcRenderer.invoke("payments-check-status", provider, referenceId),
});
