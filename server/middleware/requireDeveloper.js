// server/middleware/requireDeveloper.js — must run after requireAuth. Unlike
// requireAdmin (which now also accepts 'developer'), this is the strict gate
// for developer-only routes that a business admin must never reach.
export function requireDeveloper(req, res, next) {
  if (req.user?.role !== "developer") return res.status(403).json({ error: "Developer privileges required." });
  next();
}
