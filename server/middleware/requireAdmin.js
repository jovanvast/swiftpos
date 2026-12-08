// server/middleware/requireAdmin.js — must run after requireAuth. Mirrors the
// isCurrentUserAdmin() guards already used client-side before supplier/
// expense/adjustment/PO/void/discount-rule mutations.
// 'developer' is treated as admin-plus (see requireDeveloper.js for the
// stricter developer-only gate) so every admin-gated route also works for
// the developer account without per-route changes.
export function requireAdmin(req, res, next) {
  if (req.user?.role !== "admin" && req.user?.role !== "developer") {
    return res.status(403).json({ error: "Admin privileges required." });
  }
  next();
}
