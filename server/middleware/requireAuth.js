// server/middleware/requireAuth.js — validates the Bearer session token and
// attaches the authenticated user to req.user.
import { validateToken } from "../lib/sessions.js";

export function createRequireAuth(db) {
  return function requireAuth(req, res, next) {
    const header = req.get("authorization") || "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : null;
    const user = validateToken(db, token);
    if (!user) return res.status(401).json({ error: "Not authenticated." });
    req.user = user;
    req.sessionToken = token;
    next();
  };
}
