import fs from "node:fs";
import path from "node:path";
import { openDatabase } from "../db/connection.js";
import { hashPassword, verifyPassword } from "../lib/auth-pbkdf2.js";

if (!process.argv.includes("--confirm")) {
  console.error("This resets the developer account password and signs out that account.");
  console.error("Run with --confirm to proceed. A database backup is created first.");
  process.exit(1);
}

function readSecret(prompt) {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== "function") {
    throw new Error("Run this command in an interactive terminal.");
  }

  return new Promise((resolve, reject) => {
    let value = "";
    const finish = error => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = chunk => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") return finish(new Error("Password reset cancelled."));
        if (char === "\r" || char === "\n") return finish();
        if (char === "\b" || char === "\u007f") {
          value = value.slice(0, -1);
        } else if (char >= " ") {
          value += char;
        }
      }
    };

    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

const db = openDatabase();
try {
  const user = db.prepare(
    "SELECT id, username FROM users WHERE username = ? AND role = 'developer'"
  ).get("jovandev");
  if (!user) throw new Error("Developer account jovandev was not found.");

  const password = await readSecret("New password (minimum 8 characters): ");
  const confirmation = await readSecret("Confirm new password: ");
  if (password !== confirmation) throw new Error("Passwords do not match.");
  const credentials = hashPassword(password);

  const backupDir = path.join(path.dirname(db.name), "backups");
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = path.join(backupDir, `swiftpos-before-developer-password-reset-${stamp}.db`);
  await db.backup(backupPath);

  db.transaction(() => {
    db.prepare(
      "UPDATE users SET salt = ?, hash = ?, iterations = ?, must_change_password = 0 WHERE id = ? AND role = 'developer'"
    ).run(credentials.salt, credentials.hash, credentials.iterations, user.id);
    const updatedUser = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id);
    if (!verifyPassword(updatedUser, password)) {
      throw new Error("Password verification failed; the update was rolled back.");
    }
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  }).immediate();

  // eslint-disable-next-line no-console -- report the local backup location after a successful reset.
  console.log(`Developer password reset for ${user.username}. Backup saved to ${backupPath}`);
} finally {
  db.close();
}
