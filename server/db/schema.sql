-- server/db/schema.sql — Swift POS server database schema (SQLite)
-- Translated from js/db.js's Dexie schema (v5) + a new users/sessions layer
-- for centralized auth. All CREATE statements are idempotent.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','staff','developer')),
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  address TEXT,
  credit_limit REAL NOT NULL DEFAULT 0,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT,
  barcode TEXT,
  unit_price REAL NOT NULL,
  cost_price REAL NOT NULL DEFAULT 0,
  quantity INTEGER NOT NULL DEFAULT 0,
  reorder_level INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  updated_at TEXT NOT NULL,
  -- T-072: products are soft-deleted (never physically removed) so historical
  -- adjustments, purchase-order lines, and discount rules that reference this
  -- id (real foreign keys, unlike sales.lines' embedded JSON snapshot) never
  -- hit a FOREIGN KEY constraint failure or point at nothing.
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_products_barcode  ON products(barcode);

-- Dexie's *supplierIds multi-entry index -> join table
CREATE TABLE IF NOT EXISTS product_suppliers (
  product_id TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  PRIMARY KEY (product_id, supplier_id)
);
CREATE INDEX IF NOT EXISTS idx_product_suppliers_supplier ON product_suppliers(supplier_id);

CREATE TABLE IF NOT EXISTS cash_shifts (
  id TEXT PRIMARY KEY,
  register_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  opening_float REAL NOT NULL CHECK (opening_float >= 0),
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  counted_cash REAL,
  expected_cash REAL,
  variance REAL,
  closed_by_user_id TEXT REFERENCES users(id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_shifts_one_open_per_register
  ON cash_shifts(register_id) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS cash_drawer_movements (
  id TEXT PRIMARY KEY,
  shift_id TEXT NOT NULL REFERENCES cash_shifts(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  amount REAL NOT NULL CHECK (amount > 0),
  note TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cash_drawer_movements_shift ON cash_drawer_movements(shift_id);

CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY,
  invoice_number TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  created_at_date TEXT NOT NULL,
  payment_method TEXT,
  payment_reference TEXT,
  cash_received REAL,
  change_given REAL,
  shift_id TEXT REFERENCES cash_shifts(id),
  subtotal REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0,
  discount_type TEXT,
  discount_value REAL,
  auto_discount REAL NOT NULL DEFAULT 0,
  applied_rules TEXT,
  tax REAL NOT NULL DEFAULT 0,
  tax_rate REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL,
  lines TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed','voided','return')),
  original_sale_id TEXT REFERENCES sales(id),
  reason TEXT,
  void_reason TEXT,
  voided_at TEXT,
  created_by_user_id TEXT REFERENCES users(id),
  customer_id TEXT REFERENCES customers(id)
);
CREATE INDEX IF NOT EXISTS idx_sales_created_at      ON sales(created_at);
CREATE INDEX IF NOT EXISTS idx_sales_created_at_date ON sales(created_at_date);
CREATE INDEX IF NOT EXISTS idx_sales_original_sale_id ON sales(original_sale_id);
CREATE INDEX IF NOT EXISTS idx_sales_status          ON sales(status);
-- idx_sales_customer_id is created in migrate.js, after the additive
-- ALTER TABLE below runs for databases pre-dating this column — creating it
-- here unconditionally would fail against those on the very upgrade run
-- that's supposed to add the column.

-- A customer's credit balance is derived (SUM of credit sales minus SUM of
-- payments), never stored, to avoid the drift a cached running total invites —
-- same "derive from indexed rows" pattern already used for reports.
CREATE TABLE IF NOT EXISTS customer_payments (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  amount REAL NOT NULL,
  method TEXT,
  note TEXT,
  shift_id TEXT REFERENCES cash_shifts(id),
  created_at TEXT NOT NULL,
  created_by_user_id TEXT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_customer_payments_customer_id ON customer_payments(customer_id);

CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  amount REAL NOT NULL,
  category TEXT,
  description TEXT
);
CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date);

CREATE TABLE IF NOT EXISTS adjustments (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  delta INTEGER NOT NULL,
  old_qty INTEGER,
  new_qty INTEGER,
  reason TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by_user_id TEXT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_adjustments_product_id ON adjustments(product_id);
CREATE INDEX IF NOT EXISTS idx_adjustments_created_at ON adjustments(created_at);

CREATE TABLE IF NOT EXISTS purchase_orders (
  id TEXT PRIMARY KEY,
  supplier_id TEXT REFERENCES suppliers(id),
  date TEXT,
  ref TEXT,
  status TEXT NOT NULL DEFAULT 'received',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_po_supplier_id ON purchase_orders(supplier_id);
CREATE INDEX IF NOT EXISTS idx_po_created_at  ON purchase_orders(created_at);
CREATE INDEX IF NOT EXISTS idx_po_status      ON purchase_orders(status);

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL,
  cost_price REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_po_lines_po_id ON purchase_order_lines(purchase_order_id);

CREATE TABLE IF NOT EXISTS discount_rules (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('pct','fixed')),
  value REAL NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('cart','product')),
  product_id TEXT REFERENCES products(id),
  min_qty INTEGER,
  min_amount REAL,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_discount_rules_scope  ON discount_rules(scope);
CREATE INDEX IF NOT EXISTS idx_discount_rules_active ON discount_rules(active);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
