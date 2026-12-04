import { test, expect } from "@playwright/test";

/**
 * Phone-first vertical step list: the same flow document as the graph, read top-down.
 *   npx playwright test tests/flow-step-list.spec.ts
 */
const PHONE = { width: 360, height: 640 };
const cards = (page: import("@playwright/test").Page) => page.getByTestId("step-card");

test("phone: the list is the default view of the sample flow, the graph is one tap away and the choice persists", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/milanochat/#/flows");
  await expect(page.getByTestId("step-list")).toBeVisible();
  await expect(cards(page)).toHaveCount(6);
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await expect(page.getByTestId("step-branch")).toHaveText([/العراق/, /عمان/, /الإمارات/]);
  await expect(page.getByTestId("flow-view-list")).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByTestId("flow-view-graph").click();
  await expect(page.locator(".react-flow__node")).toHaveCount(6);
  await expect(page.getByTestId("step-list")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".react-flow__node")).toHaveCount(6);
  await page.getByTestId("flow-view-list").click();
  await expect(cards(page)).toHaveCount(6);
});

test("desktop: the graph stays the default and the list toggle is available", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await expect(page.locator(".react-flow__node")).toHaveCount(6);
  await expect(page.getByTestId("flow-view-graph")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("flow-view-list").click();
  await expect(cards(page)).toHaveCount(6);
});

test("phone: collapse a branch, open a card in the step sheet, insert a step from a + slot, undo", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/milanochat/#/flows");
  const branch = page.getByTestId("step-branch").first();
  await branch.click();
  await expect(branch).toHaveAttribute("aria-expanded", "false");
  await expect(cards(page)).toHaveCount(5);
  await branch.click();
  await expect(cards(page)).toHaveCount(6);

  await cards(page).nth(1).click();
  const sheet = page.getByTestId("step-settings-panel");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("textbox", { name: "نص الرسالة" }).fill("نص من القائمة");
  await expect(cards(page).nth(1)).toContainText("نص من القائمة");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // "+" between step 2 and step 3: the new step is linked in between (same insert as the canvas "+").
  await page.getByTestId("step-slot-between").nth(1).click();
  await page.getByTestId("add-step-menu").getByTestId("pal-kind-delay").click();
  await expect(cards(page)).toHaveCount(7);
  await expect(cards(page).nth(2)).toHaveAttribute("data-kind", "delay");
  await expect(cards(page).nth(3)).toHaveAttribute("data-kind", "question");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "تراجع عن الخطوة", exact: true }).click();
  await expect(cards(page)).toHaveCount(6);
  await expect(cards(page).nth(2)).toHaveAttribute("data-kind", "question");

  // Every list control is a >= 44px touch target.
  for (const el of await page.getByTestId("step-list-view").locator("button").all()) {
    const box = (await el.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});
