// server/db/migrate.js — applies schema.sql idempotently, then seeds defaults.
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Mirrors js/db.js's DEFAULT_CATEGORIES/DEFAULT_EXPENSE_CATEGORIES — duplicated
// here (not imported) because db.js itself is Dexie-specific client code, out
// of scope for this pass; these are plain seed data, not shared business logic.
const DEFAULT_CATEGORIES = [
  "Engine & drivetrain",
  "Brakes & suspension",
  "Electrical & batteries",
  "Filters & fluids",
  "Body & accessories",
  "Tools & consumables",
  "General",
];
const DEFAULT_EXPENSE_CATEGORIES = ["Rent", "Utilities", "Transport", "Supplies", "Wages", "Other"];

const DEFAULT_SETTINGS = {
  shopName: "Swift POS",
  slogan: "Spare parts · sales & stock",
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
  // The column now exists either way (freshly created table, or just altered
  // above) — safe to create the index unconditionally here.
  db.exec("CREATE INDEX IF NOT EXISTS idx_sales_customer_id ON sales(customer_id)");

  const productCols = db.prepare("PRAGMA table_info(products)").all().map(c => c.name);
  if (!productCols.includes("deleted")) {
    db.exec("ALTER TABLE products ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0");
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
