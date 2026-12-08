// server/lib/error-log.js — small in-memory ring buffer of recent server
// errors, for the developer panel's "Recent errors" card. Deliberately not a
// DB table: this is "what just broke" diagnostics, not a permanent audit log,
// and it's lost on restart (which is fine — a restart is itself visible via
// the diagnostics uptime figure).
const MAX_ENTRIES = 200;
const entries = [];

export function logError({ source, message, stack, method, path } = {}) {
  entries.push({
    timestamp: new Date().toISOString(),
    source: source || "error",
    message: message || "Unknown error",
    stack: stack || null,
    method: method || null,
    path: path || null,
  });
  if (entries.length > MAX_ENTRIES) entries.shift();
}

export function getRecentErrors() {
  return entries.slice().reverse();
}
