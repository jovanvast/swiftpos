// server/db/connection.js — opens the SQLite database used by the whole server.
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Opens (creating if needed) the server's SQLite database.
 * @param {string} [dbPath] defaults to $SWIFTPOS_DB_PATH, else server/data/swiftpos.db.
 *   Pass ":memory:" for an ephemeral in-process DB (used by tests).
 */
export function openDatabase(dbPath = process.env.SWIFTPOS_DB_PATH || path.join(__dirname, "..", "data", "swiftpos.db")) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  // WAL lets readers (dashboard polling) proceed while a writer holds the lock —
  // matters once several terminals hit the same DB concurrently.
  if (dbPath !== ":memory:") db.pragma("journal_mode = WAL");
  return db;
}
