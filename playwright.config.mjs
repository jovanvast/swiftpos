// playwright.config.mjs — T-070: E2E tests drive the real Electron app (via
// _electron) against a real server instance on a temp SQLite file, covering
// the 5 critical flows end to end: onboarding, checkout, adjustment,
// stock-in, return, and reports. Separate from the Vitest suites (`npm test`)
// — run with `npm run test:e2e`. Electron's single-instance lock means only
// one Swift POS process can run at a time on this machine, so workers must
// stay at 1 and any manually-launched instance must be closed first.
export default {
  testDir: "tests/e2e",
  timeout: 60_000,
  workers: 1,
  fullyParallel: false,
  reporter: "list",
};
