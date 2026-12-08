// server/routes/auth.js — mirrors js/auth.js's setupAuth/verifyLogin/
// changePassword/changeUsername/addUser/removeUser/listUsers, centralized.
import express from "express";
import crypto from "node:crypto";
import { hashPassword, verifyPassword, deriveHash, MIN_PASSWORD_LENGTH } from "../lib/auth-pbkdf2.js";
import { createSession, deleteSession, sweepExpiredSessions } from "../lib/sessions.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

function publicUser(u) {
  return { id: u.id, username: u.username, role: u.role, mustChangePassword: !!u.must_change_password };
}

export function createAuthRouter({ db, requireAuth }) {
  const router = express.Router();

  // Lets a client know whether to show "Create Admin Account" or "Sign in"
  // without a side-effecting call to /setup. Mirrors GET /payments/config-status.
  router.get("/config-status", (req, res) => {
    const count = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
    res.json({ configured: count > 0 });
  });

  // First-run only: creates the first (admin) account. Refuses if any user exists.
  router.post("/setup", (req, res) => {
    const count = db.prepare("SELECT COUNT(*) AS n FROM users").get().n;
    if (count > 0) return res.status(409).json({ error: "Login already exists. Sign in instead." });

    const username = String(req.body?.username || "").trim() || "admin";
    let creds;
    try {
      creds = hashPassword(req.body?.password);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const user = {
      id: crypto.randomUUID(),
      username,
      ...creds,
      role: "admin",
      must_change_password: 0,
      created_at: new Date().toISOString(),
    };
    db.prepare(
      "INSERT INTO users (id, username, salt, hash, iterations, role, must_change_password, created_at) VALUES (@id, @username, @salt, @hash, @iterations, @role, @must_change_password, @created_at)"
    ).run(user);

    sweepExpiredSessions(db);
    const token = createSession(db, user.id);
    res.json({ token, user: publicUser({ ...user }) });
  });

  router.post("/login", (req, res) => {
    const username = String(req.body?.username || "").trim();
    const password = req.body?.password || "";
    const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
    if (!user) {
      // Timing defense: always derive a hash even for an unknown username, so
      // response time doesn't leak whether the account exists.
      deriveHash(String(password), crypto.randomBytes(16));
      return res.status(401).json({ error: "Incorrect username or password." });
    }
    if (!verifyPassword(user, password)) {
      return res.status(401).json({ error: "Incorrect username or password." });
    }
    sweepExpiredSessions(db);
    const token = createSession(db, user.id);
    res.json({ token, user: publicUser(user) });
  });

  router.post("/logout", requireAuth, (req, res) => {
    deleteSession(db, req.sessionToken);
    res.json({ ok: true });
  });

  router.post("/change-password", requireAuth, (req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    if (!verifyPassword(req.user, currentPassword)) {
      return res.status(400).json({ error: "Current password is incorrect." });
    }
    let creds;
    try {
      creds = hashPassword(newPassword);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    db.prepare("UPDATE users SET salt=?, hash=?, iterations=?, must_change_password=0 WHERE id=?")
      .run(creds.salt, creds.hash, creds.iterations, req.user.id);
    res.json({ ok: true });
  });

  router.post("/change-username", requireAuth, (req, res) => {
    const next = String(req.body?.newUsername || "").trim();
    if (!next) return res.status(400).json({ error: "Username is required." });
    if (next.length < 2) return res.status(400).json({ error: "Username must be at least 2 characters." });
    if (!verifyPassword(req.user, req.body?.currentPassword)) {
      return res.status(400).json({ error: "Current password is incorrect." });
    }
    const taken = db.prepare("SELECT id FROM users WHERE username = ? AND id != ?").get(next, req.user.id);
    if (taken) return res.status(400).json({ error: "That username is already taken." });
    db.prepare("UPDATE users SET username=? WHERE id=?").run(next, req.user.id);
    res.json({ username: next });
  });

  router.get("/users", requireAuth, requireAdmin, (req, res) => {
    const users = db.prepare("SELECT id, username, role, created_at FROM users ORDER BY created_at").all();
    res.json(users.map(u => ({ id: u.id, username: u.username, role: u.role, createdAt: u.created_at })));
  });

  router.post("/users", requireAuth, requireAdmin, (req, res) => {
    const username = String(req.body?.username || "").trim();
    const role = req.body?.role === "admin" ? "admin" : "staff";
    if (!username) return res.status(400).json({ error: "Username is required." });
    if (username.length < 2) return res.status(400).json({ error: "Username must be at least 2 characters." });
    const taken = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
    if (taken) return res.status(400).json({ error: "That username is already taken." });
    let creds;
    try {
      creds = hashPassword(req.body?.password);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const user = {
      id: crypto.randomUUID(), username, ...creds, role,
      must_change_password: 0, created_at: new Date().toISOString(),
    };
    db.prepare(
      "INSERT INTO users (id, username, salt, hash, iterations, role, must_change_password, created_at) VALUES (@id, @username, @salt, @hash, @iterations, @role, @must_change_password, @created_at)"
    ).run(user);
    res.status(201).json({ id: user.id, username: user.username, role: user.role, createdAt: user.created_at });
  });

  router.delete("/users/:id", requireAuth, requireAdmin, (req, res) => {
    const targetId = req.params.id;
    if (targetId === req.user.id) return res.status(400).json({ error: "You cannot remove your own account while signed in." });
    const target = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId);
    if (!target) return res.status(404).json({ error: "User not found." });
    if (target.role === "admin") {
      const adminCount = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;
      if (adminCount <= 1) return res.status(400).json({ error: "At least one admin account must remain." });
    }
    try {
      db.transaction(() => {
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(targetId);
        db.prepare("DELETE FROM users WHERE id = ?").run(targetId);
      })();
    } catch (err) {
      if (String(err.code) === "SQLITE_CONSTRAINT_FOREIGNKEY") {
        return res.status(409).json({ error: "Cannot remove: this user has historical sales or adjustments recorded." });
      }
      throw err;
    }
    res.json({ username: target.username });
  });

  return router;
}

export { MIN_PASSWORD_LENGTH };
