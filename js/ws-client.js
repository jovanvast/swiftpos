// js/ws-client.js — WebSocket connection to the Swift POS server, per the
// server's real handshake (server/ws/broadcast.js): client sends
// {type:"auth", token} first, connection isn't "live" until an "auth.ok"
// frame comes back. No offline mode — callers should treat "not connected"
// as "block writes" (see wireConnectionBanner in app.js).
import { getServerUrl, getToken } from "./api-client.js";

let socket = null;
let reconnectTimer = null;
let reconnectDelay = 1000;
const MAX_RECONNECT_DELAY = 15000;
let connected = false;
const listeners = new Map(); // event name -> Set<fn>
const statusListeners = new Set();

function emitStatus(isConnected) {
  connected = isConnected;
  for (const fn of statusListeners) fn(isConnected);
}

export function isConnected() { return connected; }

export function onStatusChange(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event)?.delete(fn);
}

function dispatch(event, payload) {
  for (const fn of listeners.get(event) || []) {
    try { fn(payload); } catch (err) { console.error(`ws handler for ${event} failed:`, err); }
  }
}

function wsUrlFromServerUrl(serverUrl) {
  return serverUrl.replace(/^http/i, "ws") + "/ws";
}

export function connect() {
  const base = getServerUrl();
  const token = getToken();
  if (!base || !token) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;

  clearTimeout(reconnectTimer);
  let sock;
  try {
    sock = new WebSocket(wsUrlFromServerUrl(base));
  } catch {
    scheduleReconnect();
    return;
  }
  socket = sock;

  sock.addEventListener("open", () => {
    sock.send(JSON.stringify({ type: "auth", token: getToken() }));
  });

  sock.addEventListener("message", (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.event === "auth.ok") {
      reconnectDelay = 1000;
      emitStatus(true);
      return;
    }
    if (msg.event) dispatch(msg.event, msg.payload);
  });

  sock.addEventListener("close", () => {
    emitStatus(false);
    socket = null;
    scheduleReconnect();
  });

  sock.addEventListener("error", () => {
    try { sock.close(); } catch { /* already closing */ }
  });
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectDelay = Math.min(reconnectDelay * 1.5, MAX_RECONNECT_DELAY);
    connect();
  }, reconnectDelay);
}

export function disconnect() {
  clearTimeout(reconnectTimer);
  emitStatus(false);
  if (socket) {
    socket.onclose = null; // avoid triggering a reconnect on an intentional close
    try { socket.close(); } catch { /* ignore */ }
    socket = null;
  }
}
