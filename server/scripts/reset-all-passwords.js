import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { openDatabase } from "../db/connection.js";
import { hashPassword, verifyPassword } from "../lib/auth-pbkdf2.js";

if (!process.argv.includes("--confirm")) {
  console.error("This resets every account password and signs out all users.");
  console.error("Run with --confirm to proceed. A database backup is created first.");
  process.exit(1);
}

const db = openDatabase();
try {
  const users = db.prepare("SELECT id, username, role FROM users ORDER BY username").all();
  if (!users.length) throw new Error("No user accounts found; refusing to continue.");

  const backupDir = path.join(path.dirname(db.name), "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `swiftpos-before-password-reset-${stamp}.db`);
  await db.backup(backupPath);

  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%_-";
  const credentials = users.map(user => {
    const password = Array.from({ length: 20 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
    return { user, password, creds: hashPassword(password) };
  });

  db.transaction(() => {
    const update = db.prepare(
      "UPDATE users SET salt = ?, hash = ?, iterations = ?, must_change_password = 1 WHERE id = ?"
    );
    for (const { user, creds } of credentials) {
      update.run(creds.salt, creds.hash, creds.iterations, user.id);
    }
    db.prepare("DELETE FROM sessions").run();
  }).immediate();

  for (const { user, password } of credentials) {
    const stored = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id);
    if (!verifyPassword(stored, password) || !stored.must_change_password) {
      throw new Error(`Password verification failed for ${user.username}.`);
    }
  }

  // eslint-disable-next-line no-console -- generated temporary credentials must be delivered to the local operator.
  console.log(JSON.stringify({
    backup: backupPath,
    note: "Temporary passwords; each user must choose a new password at next sign-in.",
    accounts: credentials.map(({ user, password }) => ({ username: user.username, role: user.role, temporaryPassword: password })),
  }, null, 2));
} finally {
  db.close();
}
