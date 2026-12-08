// server/ws/broadcast.js — one WebSocket server mounted at /ws on the same
// HTTP port as the REST API. A client's first frame must be {type:"auth",
// token}; unauthenticated sockets are dropped after a short grace period.
import { WebSocketServer } from "ws";
import { validateToken } from "../lib/sessions.js";

const AUTH_GRACE_MS = 5000;

export function attachWebSocketServer(httpServer, db) {
  const wss = new WebSocketServer({ server: httpServer, path: "/ws" });
  const authenticated = new Set();

  wss.on("connection", (ws) => {
    const graceTimer = setTimeout(() => {
      if (!authenticated.has(ws)) ws.close(4001, "Authentication timeout");
    }, AUTH_GRACE_MS);

    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg?.type === "auth") {
        const user = validateToken(db, msg.token);
        if (user) {
          authenticated.add(ws);
          clearTimeout(graceTimer);
          ws.send(JSON.stringify({ event: "auth.ok", payload: { userId: user.id }, ts: Date.now() }));
        } else {
          ws.close(4001, "Invalid token");
        }
      }
    });

    ws.on("close", () => { authenticated.delete(ws); clearTimeout(graceTimer); });
  });

  function broadcast(event, payload) {
    const frame = JSON.stringify({ event, payload, ts: Date.now() });
    for (const ws of authenticated) {
      if (ws.readyState === ws.OPEN) ws.send(frame);
    }
  }

  return { wss, broadcast };
}
