import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../../server/db/connection.js";
import { migrate } from "../../server/db/migrate.js";

describe("database migrations", () => {
  let db;

  afterEach(() => {
    db?.close();
    db = undefined;
  });

  it("adds the cash-shift sales column before creating its index on an existing database", () => {
    db = openDatabase(":memory:");
    db.exec(`
      CREATE TABLE sales (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        created_at_date TEXT NOT NULL,
        status TEXT NOT NULL,
        original_sale_id TEXT
      )
    `);

    expect(() => migrate(db)).not.toThrow();

    const salesColumns = db.prepare("PRAGMA table_info(sales)").all().map(column => column.name);
    expect(salesColumns).toContain("shift_id");
    expect(db.prepare("PRAGMA index_info(idx_sales_shift_id)").all().map(column => column.name)).toEqual(["shift_id"]);
  });
});
