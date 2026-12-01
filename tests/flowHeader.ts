import { expect, type Page } from "@playwright/test";

/**
 * Flow Builder header helpers: the header is one row (back, name + channel badge,
 * switcher, issues, Publish, "⋯"). Language, flow actions, files and the
 * operator-only "Advanced versions" live behind the "⋯" menu.
 */
export async function openMore(page: Page) {
  const list = page.getByTestId("flow-more-list");
  if (await list.isVisible()) return list;
  await page.getByTestId("flow-more-menu").click();
  await expect(list).toBeVisible();
  return list;
}

/** Click one item of the "⋯" menu by its accessible name (the menu closes after it). */
export async function moreAction(page: Page, name: string) {
  const list = await openMore(page);
  await list.getByRole("button", { name, exact: true }).click();
}

/** Operator only: "⋯ > Advanced versions" panel with the live revision controls. */
export async function openAdvanced(page: Page) {
  const panel = page.getByTestId("flow-advanced-panel");
  if (await panel.isVisible()) return panel;
  const list = await openMore(page);
  await list.getByTestId("flow-advanced-versions").click();
  await expect(panel).toBeVisible();
  return panel;
}

/** Operator only: the full revisions panel (catalog, readiness, activate/rollback). */
export async function openOperatorPublications(page: Page) {
  const panel = await openAdvanced(page);
  await panel.getByTestId("flow-publications-operator").click();
  await expect(panel).toHaveCount(0);
}

/** Close the Advanced versions panel (its overlay covers the editor while open). */
export async function closeAdvanced(page: Page) {
  const panel = page.getByTestId("flow-advanced-panel");
  await panel.getByRole("button", { name: /^(إغلاق|Close)$/ }).click();
  await expect(panel).toHaveCount(0);
}

/** Operator specs: open the builder and the Advanced versions panel. */
export async function gotoAdvanced(page: Page) {
  await page.goto("/milanochat/#/flows");
  return openAdvanced(page);
}
