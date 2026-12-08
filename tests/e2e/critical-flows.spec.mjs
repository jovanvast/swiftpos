// tests/e2e/critical-flows.spec.mjs — T-070: drives the real Electron app
// (not a mock, not a unit test) against a real server through the 5 flows the
// backlog called out: onboarding (setup), checkout, stock adjustment,
// stock-in (purchase order), return, and reports. One continuous session,
// one product, so each step's state feeds the next — mirrors the sequential
// describe-block style already used in tests/server/*.test.mjs.
import { test, expect } from "@playwright/test";
import { startTestServer, launchApp } from "./helpers.mjs";

test.describe.configure({ mode: "serial" });

test.describe("critical flows", () => {
  let server, app, window, productSku, productName, invoiceNumber, staffUsername;

  test.beforeAll(async () => {
    server = await startTestServer();
    ({ app, window } = await launchApp());
    productSku = `E2E-${Date.now()}`;
    productName = "E2E Test Widget";
  });

  test.afterAll(async () => {
    await app.close();
    await server.close();
  });

  test("connects to the server and completes the onboarding wizard", async () => {
    await window.locator("#server-gate-url").fill(server.baseUrl);
    await window.locator("#server-gate-form button[type=submit]").click();

    // Fresh server -> first terminal sees the setup wizard, not a sign-in form.
    await expect(window.locator("#onboarding-wizard")).toBeVisible();
    await window.locator('.ob-step[data-step="1"] [data-ob="next"]').click();
    await window.locator('.ob-step[data-step="2"] [data-ob="next"]').click();
    await window.locator('.ob-step[data-step="3"] [data-ob="next"]').click();

    await window.locator("#ob-username").fill("e2eadmin");
    await window.locator("#ob-password").fill("E2ePassword123");
    await window.locator("#ob-confirm").fill("E2ePassword123");
    await window.locator('.ob-step[data-step="4"] [data-ob="next"]').click();

    await window.locator('.ob-step[data-step="5"] [data-ob="finish"]').click();
    await expect(window.locator("#app-shell")).toBeVisible();
    await expect(window.locator("#pos-search")).toBeVisible();

    // Fixed top-right "signed in as" indicator — visible on every panel so
    // whoever's at the till can see which account/role is active.
    await expect(window.locator("#current-user-name")).toHaveText("e2eadmin");
    await expect(window.locator("#current-user-role")).toHaveText("Admin");
  });

  test("admin adds a staff user (regression: form field ids must match the JS handler)", async () => {
    // A prior bug had auth-add-user-form's JS handler reading getElementById
    // ids that didn't exist in the markup (auth-add-username/-password/-role
    // vs. the real add-user-name/-pass/-role) — it always read empty values
    // and always failed with "Username and password are required.", even for
    // a genuine admin typing real values. Only a real UI-driving test like
    // this one catches an id mismatch like that; server/unit tests can't.
    await window.locator('[data-panel="settings"]').click();
    staffUsername = `e2estaff${Date.no ()};
    await window.locator("#add-user-name").fill(staffUsername);
    await window.locator("#add-user-pass").fill("StaffPass123");
    await window.locator("#add-user-confirm").fill("StaffPass123");
    await window.locator("#add-user-role").selectOption("staff");
    await window.locator("#auth-add-user-form button[type=submit]").click();
    await expect(window.locator(".toast.success").last()).toContainText("${staffUsername}" created`);
    await expect(window.locator("#auth-users-list")).toContainText(staffUsername) });

  test("adds a product that starts out at low stock", async () => {
    await window.locator('[data-panel="products"]').click();
    await window.locator("#pf-sku").fill(productSku);
    await window.locator("#pf-name").fill(productName);
    await window.locator("#pf-price").fill("25");
    await window.locator("#pf-qty").fill("3"); // pf-reorder defaults to 5, so 3 <= 5 is "low stock"
    await window.locator("#product-form button[type=submit]").click();
    await expect(window.locator(".toast.success").last()).toBeVisible();
  });

  test("stock adjustment: corrects the low-stock product's quantity", async () => {
    await window.locator('[data-panel="stock"]').click();
    await window.getByRole("button", { name: "Adjust", exact: true }).click();
    await window.locator("#adj-delta").fill("2"); // 3 -> 5, still at the reorder threshold
    await window.locator("#adj-form button[type=submit]").click();
    await expect(window.locator("#adj-card")).toBeHidden();
  });

  test("checkout: sells the product for cash and shows a receipt", async () => {
    await window.locator('[data-panel="pos"]').click();
    await window.locator("#btn-cash-shift").click();
    await window.locator("#modal-prompt-input").fill("100");
    await window.locator("#modal-ok").click();
    await expect(window.locator("#cash-drawer-state")).toHaveText("Shift open");
    await window.locator("#pos-search").fill(productSku);
    await window.locator(".product-card-g").click();
    await expect(window.locator("#cart-lines")).toContainText(productName);

    await window.locator("#cash-amount-received").fill("30");
    await expect(window.locator("#cash-change-amount")).toContainText("5.00");
    await window.locator("#btn-checkout").click();
    await expect(window.locator("#receipt-modal")).toBeVisible();
    await expect(window.locator("#receipt-content")).toContainText("Cash received");
    await expect(window.locator("#receipt-content")).toContainText("Change");
    const meta = await window.locator("#receipt-content .meta").textContent();
    invoiceNumber = meta.split("·")[0].trim();
    expect(invoiceNumber).toMatch(/^INV-\d+/);
    await window.locator("#receipt-btn-close").click();
    await expect(window.locator("#receipt-modal")).toBeHidden();
    await expect(window.locator("#cash-drawer-detail")).toContainText("$125.00");
  });

  test("stock-in: receives a purchase order and increases quantity", async () => {
    await window.locator('[data-panel="stockin"]').click();
    await window.locator("#po-add-line").click();
    await window.locator(".po-product").last().selectOption({ label: `${productSku} — ${productName}` });
    await window.locator(".po-qty").last().fill("10");
    await window.locator(".po-cost").last().fill("12");
    await window.locator("#po-form button[type=submit]").click();
    // po-history-body doesn't show SKU/product name (date, ref, supplier, line
    // count, total cost only) — confirm the stock-in landed via the actual
    // quantity instead. Before this: 5 (post-adjustment) - 1 (sold) + 1
    // (returned next) isn't known yet since the return hasn't run — but the
    // PO alone should already be reflected: 4 (after the cash sale) + 10 = 14.
    await window.locator('[data-panel="pos"]').click();
    await window.locator("#pos-search").fill(productSku);
    await expect(window.locator(".product-card-g .pcg-pill")).toHaveText("14 left");
  });

  test("return: refunds the sold unit and restocks it", async () => {
    await window.locator('[data-panel="returns"]').click();
    await window.locator("#ret-search").fill(invoiceNumber);
    await window.locator("#ret-find").click();
    await expect(window.locator("#ret-results")).toContainText(invoiceNumber);

    await window.locator("#ret-results button", { hasText: "Process return" }).click();
    await window.locator("#modal-ok").click(); // confirmModal
    await expect(window.locator("#ret-results")).toContainText("Return processed");
    await expect(window.locator("#cash-drawer-detail")).toContainText("$100.00");
    await window.locator('[data-panel="pos"]').click();
    await window.locator("#btn-cash-shift").click();
    await window.locator("#modal-prompt-input").fill("100");
    await window.locator("#modal-ok").click();
    await expect(window.locator(".toast.success").last()).toContainText("Drawer balanced");
  });

  test("reports: the sale and its cashier show up", async () => {
    await window.locator('[data-panel="reports"]').click();
    await expect(window.locator("#rep-sales-body")).toContainText(invoiceNumber);
    await expect(window.locator("#rep-cashier-body")).toContainText("e2eadmin");
  });

  test("staff login: reports are hidden and login doesn't crash the app", async () => {
    // Regression check: reports.js is now requireAdmin-gated server-side
    // (server/routes/reports.js), but renderAll() calls renderReports()
    // unconditionally on every login, staff included. Without the
    // isCurrentUserAdmin() guard in js/panels/reports.js, a staff login would
    // 403 on getSalesByCashier() and crash the whole bootstrap — this proves
    // it doesn't, against the real app rather than just the server route.
    await window.locator("#current-user-badge").click();
    await expect(window.locator("#auth-gate")).toBeVisible();
    await window.locator("#auth-username").fill(staffUsername);
    await window.locator("#auth-password").fill("StaffPass123");
    await window.locator("#auth-form button[type=submit]").click();

    await expect(window.locator("#app-shell")).toBeVisible();
    await expect(window.locator("#pos-search")).toBeVisible();
    await expect(window.locator('[data-panel="reports"]')).toBeHidden();
    await expect(window.locator("#current-user-role")).toHaveText("Staff");
  });
});
