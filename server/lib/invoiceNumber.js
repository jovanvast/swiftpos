// server/lib/invoiceNumber.js — atomic "allocate next invoice number + do the
// rest of the write" transaction. Ports js/db.js's allocateInvoiceNumberTx
// contract: the counter increment MUST be atomic with the sale/return write,
// so two concurrent terminals never compute the same invoice number.
import { formatInvoiceNumber } from "../../shared/logic.js";

/**
 * Runs `fn(invoiceNumber)` inside one BEGIN IMMEDIATE transaction that first
 * atomically increments settings.lastInvoiceNumber. better-sqlite3 transactions
 * are fully synchronous (no `await` inside `fn`), which is what actually makes
 * this atomic — no other request's JS can interleave mid-transaction, and
 * BEGIN IMMEDIATE takes SQLite's write lock up front rather than lazily.
 * @param {import('better-sqlite3').Database} db
 * @param {(invoiceNumber: string) => any} fn synchronous — return its result
 */
export function withInvoiceNumber(db, fn) {
  const txn = db.transaction(() => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'lastInvoiceNumber'").get();
    const prev = row ? JSON.parse(row.value) : 0;
    const next = prev + 1;
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('lastInvoiceNumber', ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(JSON.stringify(next));
    return fn(formatInvoiceNumber(next));
  });
  return txn.immediate();
}
