// tests/e2e/helpers.mjs — spins up a real server (in-memory DB, same pattern
// as tests/server/helpers.mjs) and launches the real Electron app against it
// via Playwright's _electron. The Electron app is a separate OS process; it
// only ever talks to the server over real HTTP/WebSocket, exactly like a
// worker terminal on a shop LAN would.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "@playwright/test";
import electronPath from "electron";

export { startTestServer } from "../server/helpers.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export async function launchApp() {
  // Electron's default userData dir is keyed by app name, not by how it was
  // launched — without an isolated one, this reuses whatever localStorage
  // (server URL, session token, "onboarding done") a manual `npm start` run
  // already left behind, and the app skips straight past the server-gate/
  // onboarding screens this suite exists to exercise.
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "swiftpos-e2e-"));
  const app = await electron.launch({
    executablePath: electronPath,
    args: [projectRoot, `--user-data-dir=${userDataDir}`],
  });
  const window = await app.firstWindow();
  return { app, window, userDataDir };
}
