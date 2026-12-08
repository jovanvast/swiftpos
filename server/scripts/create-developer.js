// server/scripts/create-developer.js — one-time bootstrap for the hidden
// 'developer' role. There is no UI path to create the first developer
// account (see server/routes/auth.js's POST /users — 'developer' is only
// accepted from an existing developer caller), so this is run directly
// against the target database instead:
//
//   node server/scripts/create-developer.js <username> <password>
//
// Uses SWIFTPOS_DB_PATH the same way the server itself does (server/db/connection.js),
// so run it with that env var set to point at the production DB, e.g.:
//   SWIFTPOS_DB_PATH="C:\path\to\swiftpos.db" node server/scripts/create-developer.js jovan somepassword
import crypto from "node:crypto";
import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { hashPassword } from "../lib/auth-pbkdf2.js";

const [, , username, password] = process.argv;
if (!username || !password) {
  console.error("Usage: node server/scripts/create-developer.js <username> <password>");
  process.exit(1);
}

const db = openDatabase();
migrate(db);

const existing = db.prepare("SELECT id FROM users WHERE role = 'developer'").get();
if (existing) {
  console.error("A developer account already exists. Refusing to create another one from this script.");
  process.exit(1);
}
const taken = db.prepare("SELECT id FROM users WHERE username = ?").get(username.trim());
if (taken) {
  console.error(`Username "${username}" is already taken by another account.`);
  process.exit(1);
}

let creds;
try {
  creds = hashPassword(password);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const user = {
  id: crypto.randomUUID(),
  username: username.trim(),
  ...creds,
  role: "developer",
  must_change_password: 0,
  created_at: new Date().toISOString(),
};
db.prepare(
  "INSERT INTO users (id, username, salt, hash, iterations, role, must_change_password, created_at) VALUES (@id, @username, @salt, @hash, @iterations, @role, @must_change_password, @created_at)"
).run(user);

// eslint-disable-next-line no-console -- this script's whole purpose is to report the result
console.log(`Developer account "${user.username}" created. Sign in with it like any other account.`);
