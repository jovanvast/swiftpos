// server/db/migrate.js — applies schema.sql idempotently, then seeds defaults.
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Mirrors js/api-client.js's DEFAULT_CATEGORIES/DEFAULT_EXPENSE_CATEGORIES —
// duplicated here (not imported) because that's client code, out of scope for
// this pass; these are plain seed data, not shared business logic. Kept
// minimal/generic since this POS isn't tied to any one line of business —
// each shop builds out its own category list from Settings.
const DEFAULT_CATEGORIES = ["General"];
const DEFAULT_EXPENSE_CATEGORIES = ["Rent", "Utilities", "Transport", "Supplies", "Wages", "Other"];

const DEFAULT_SETTINGS = {
  shopName: "Swift POS",
  slogan: "Sales & stock",
  currency: "USD",
  taxRate: 0,
  lastInvoiceNumber: 0,
  categories: DEFAULT_CATEGORIES,
  expenseCategories: DEFAULT_EXPENSE_CATEGORIES,
};

/**
 * Creates all tables (if missing) and backfills any default settings rows
 * that don't exist yet. Safe to call on every server start.
 */
export function migrate(db) {
  const schema = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  db.exec(schema);

  // CREATE TABLE IF NOT EXISTS won't add columns to a sales table that already
  // existed before customer_id was introduced — add it explicitly if missing.
  const salesCols = db.prepare("PRAGMA table_info(sales)").all().map(c => c.name);
  if (!salesCols.includes("customer_id")) {
    db.exec("ALTER TABLE sales ADD COLUMN customer_id TEXT REFERENCES customers(id)");
  }
  if (!salesCols.includes("cash_received")) {
    db.exec("ALTER TABLE sales ADD COLUMN cash_received REAL");
  }
  if (!salesCols.includes("change_given")) {
    db.exec("ALTER TABLE sales ADD COLUMN change_given REAL");
  }
  if (!salesCols.includes("shift_id")) {
    db.exec("ALTER TABLE sales ADD COLUMN shift_id TEXT REFERENCES cash_shifts(id)");
  }
  db.exec("CREATE INDEX IF NOT EXISTS idx_sales_shift_id ON sales(shift_id)");
  const paymentCols = db.prepare("PRAGMA table_info(customer_payments)").all().map(c => c.name);
  if (!paymentCols.includes("shift_id")) {
    db.exec("ALTER TABLE customer_payments ADD COLUMN shift_id TEXT REFERENCES cash_shifts(id)");
  }
  // The column now exists either way (freshly created table, or just altered
  // above) — safe to create the index unconditionally here.
  db.exec("CREATE INDEX IF NOT EXISTS idx_sales_customer_id ON sales(customer_id)");

  const productCols = db.prepare("PRAGMA table_info(products)").all().map(c => c.name);
  if (!productCols.includes("deleted")) {
    db.exec("ALTER TABLE products ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0");
  }

  // SQLite can't ALTER a CHECK constraint, so a users table created before the
  // 'developer' role existed needs to be rebuilt (same data, new constraint)
  // rather than just altered. Detected by checking the stored table SQL —
  // schema.sql's CREATE TABLE IF NOT EXISTS above is a no-op against an
  // already-existing (pre-'developer') table, so this only fires once per DB.
  const usersTableSql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get()?.sql || "";
  if (!usersTableSql.includes("'developer'")) {
    // foreign_keys is a no-op if toggled inside a transaction, and several
    // other tables (sales, adjustments, sessions, ...) hold a REFERENCES
    // users(id) — turn enforcement off for the rename/rebuild/restore below,
    // same as connection.js turns it on at startup.
    db.pragma("foreign_keys = OFF");
    // Without this, SQLite's RENAME TO silently rewrites every other table's
    // REFERENCES users(id) clause to REFERENCES users_old(id) too (it tracks
    // the referenced name across renames by default). Dropping users_old
    // below then leaves sales/adjustments/sessions/shifts/customer_payments
    // pointing at a table that no longer exists — every statement that
    // touches those tables' FK clause (e.g. a plain DELETE FROM sessions)
    // then fails with "no such table: main.users_old". legacy_alter_table
    // keeps RENAME TO from touching other tables' schema text at all, so
    // once the real "users" table exists again under its original name,
    // those untouched REFERENCES users(id) clauses just resolve correctly.
    db.pragma("legacy_alter_table = ON");
    db.transaction(() => {
      db.exec("ALTER TABLE users RENAME TO users_old");
      db.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE COLLATE NOCASE,
          salt TEXT NOT NULL,
          hash TEXT NOT NULL,
          iterations INTEGER NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin','staff','developer')),
          must_change_password INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        )
      `);
      db.exec(`
        INSERT INTO users (id, username, salt, hash, iterations, role, must_change_password, created_at)
        SELECT id, username, salt, hash, iterations, role, must_change_password, created_at FROM users_old
      `);
      db.exec("DROP TABLE users_old");
    })();
    db.pragma("legacy_alter_table = OFF");
    db.pragma("foreign_keys = ON");
  }

  const getStmt = db.prepare("SELECT key FROM settings WHERE key = ?");
  const putStmt = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)");
  const seed = db.transaction(() => {
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      if (!getStmt.get(key)) putStmt.run(key, JSON.stringify(value));
    }
  });
  seed();
}
