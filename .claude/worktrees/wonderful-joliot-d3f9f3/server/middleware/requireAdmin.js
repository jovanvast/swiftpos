// server/middleware/requireAdmin.js — must run after requireAuth. Mirrors the
// isCurrentUserAdmin() guards already used client-side before supplier/
// expense/adjustment/PO/void/discount-rule mutations.
export function requireAdmin(req, res, next) {
  if (req.user?.role !== "admin") return res.status(403).json({ error: "Admin privileges required." });
  next();
}
