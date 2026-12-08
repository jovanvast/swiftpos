export function normalizeRegisterId(value) {
  const registerId = String(value || "").trim();
  if (!registerId || registerId.length > 120) {
    throw Object.assign(new Error("A valid register ID is required."), { status: 400 });
  }
  return registerId;
}

export function requireOpenCashShift(db, registerIdValue, user) {
  const registerId = normalizeRegisterId(registerIdValue);
  const shift = db.prepare(
    "SELECT * FROM cash_shifts WHERE register_id = ? AND closed_at IS NULL"
  ).get(registerId);
  if (!shift) {
    throw Object.assign(new Error("Open a cash drawer shift before recording cash."), { status: 409 });
  }
  if (shift.user_id !== user.id) {
    throw Object.assign(new Error("This cash drawer shift belongs to another user."), { status: 409 });
  }
  return shift;
}

export function calculateExpectedCash(db, shift) {
  const sales = db.prepare(
    "SELECT COALESCE(SUM(total), 0) AS total FROM sales WHERE shift_id = ? AND payment_method = 'cash' AND status IN ('completed','return')"
  ).get(shift.id).total;
  const payments = db.prepare(
    "SELECT COALESCE(SUM(amount), 0) AS total FROM customer_payments WHERE shift_id = ? AND method = 'cash'"
  ).get(shift.id).total;
  const movements = db.prepare(
    "SELECT COALESCE(SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END), 0) AS total FROM cash_drawer_movements WHERE shift_id = ?"
  ).get(shift.id).total;
  return Number((shift.opening_float + sales + payments + movements).toFixed(2));
}

export function cashShiftCanManage(shift, user) {
  return shift.user_id === user.id || user.role === "admin" || user.role === "developer";
}

export function cashShiftResponse(db, shift, user) {
  if (!shift) return null;
  const owner = db.prepare("SELECT username FROM users WHERE id = ?").get(shift.user_id);
  const expectedCash = shift.closed_at == null ? calculateExpectedCash(db, shift) : shift.expected_cash;
  return {
    id: shift.id,
    registerId: shift.register_id,
    openedBy: owner?.username || "Unknown",
    openedAt: shift.opened_at,
    openingFloat: shift.opening_float,
    closedAt: shift.closed_at || null,
    countedCash: shift.counted_cash ?? null,
    expectedCash,
    variance: shift.variance ?? null,
    canManage: cashShiftCanManage(shift, user),
  };
}
