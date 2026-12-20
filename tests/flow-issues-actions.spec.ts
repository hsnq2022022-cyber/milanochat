import { test, expect, type Page } from "@playwright/test";
import { MOCK_HOST, mockActivation } from "./flowActivationMock";

/**
 * Issues list actions (go to step / fix / explain) and the publish block when the draft has errors.
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-issues-actions.spec.ts
 * The publish-allowed test needs the fake host; the others are local-only.
 */
const LIB = "social_flow_library_v1";
const base = (kind: string, title: string, extra: Record<string, unknown> = {}) => ({
  kind, title, text: "", image: "", options: [], contentBlocks: [], platform: "instagram", keywords: "", triggerMode: "keyword",
  commentScope: "all", commentPostId: "", commentMatchType: "any", publicReplyText: "", inputMode: "buttons", inputField: "response",
  conditionField: "message", operator: "contains", conditionValue: "", delayValue: 1, delayUnit: "minutes", actionType: "tag",
  actionValue: "", gotoNode: "", requestMethod: "GET", requestUrl: "", ...extra,
});
const node = (id: string, y: number, data: Record<string, unknown>) => ({ id, type: "flowNode", position: { x: 0, y }, data });
/** start -> welcome(button "نعم" with no destination) ; "الهدف" is the only step nothing points to. */
const brokenDoc = () => ({
  version: 3, name: "فحص",
  nodes: [
    node("s", 0, base("trigger", "بداية", { keywords: "hi" })),
    node("m", 200, base("message", "الترحيب", { text: "أهلاً", options: [{ id: "b1", label: "نعم" }] })),
    node("t", 420, base("message", "الهدف", { text: "تم" })),
  ],
  edges: [{ id: "e1", type: "flowEdge", source: "s", target: "m", sourceHandle: "next", targetHandle: "in", data: { label: "" } }],
});
const seed = (page: Page, doc: unknown) =>
  page.addInitScript(([k, lib]) => { if (!localStorage.getItem(k as string)) localStorage.setItem(k as string, JSON.stringify(lib)); }, [LIB, { activeFlowId: "f", flows: [{ id: "f", doc }] }]);
const rows = (page: Page) => page.getByTestId("flow-issue-row");

test("issues list: every row has go-to-step; fix only where a safe fix exists; fix clears the error", async ({ page }) => {
  await seed(page, brokenDoc());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-issues").click();
  const noDest = rows(page).filter({ hasText: "بلا وجهة" });
  await expect(noDest).toHaveCount(1);
  await expect(noDest.getByTestId("flow-issue-goto")).toHaveText("اذهب للخطوة");
  await expect(noDest.getByTestId("flow-issue-fix")).toHaveText("إصلاح");
  await expect(noDest.getByTestId("flow-issue-explain")).toHaveText("اشرح لي");
  // The unreachable step has no safe deterministic fix: go-to-step and explain only.
  const unreachable = rows(page).filter({ hasText: "غير قابلة للوصول" });
  await expect(unreachable.getByTestId("flow-issue-fix")).toHaveCount(0);
  await expect(unreachable.getByTestId("flow-issue-goto")).toBeVisible();
  // Fix connects the button to the single unambiguous step; both errors disappear.
  await noDest.getByTestId("flow-issue-fix").click();
  await expect(rows(page).filter({ hasText: "بلا وجهة" })).toHaveCount(0);
  await expect(rows(page).filter({ hasText: "غير قابلة للوصول" })).toHaveCount(0);
  await expect(page.locator("[data-severity=error]")).toHaveCount(0);
});

test("go to step selects the offending step and closes the list", async ({ page }) => {
  await seed(page, brokenDoc());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-issues").click();
  await rows(page).filter({ hasText: "غير قابلة للوصول" }).getByTestId("flow-issue-goto").click();
  await expect(page.getByTestId("flow-issues-panel")).toHaveCount(0);
  await expect(page.locator("aside")).toBeVisible();
});

test("explain opens a floating panel (what / where / how) over the flows screen, free, without the AI assistant", async ({ page }) => {
  await seed(page, brokenDoc());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-issues").click();
  await rows(page).filter({ hasText: "بلا وجهة" }).getByTestId("flow-issue-explain").click();
  const box = page.getByTestId("flow-issue-explanation");
  await expect(box).toBeVisible();
  await expect(box).toContainText("ما المشكلة");
  await expect(box).toContainText("الترحيب");
  await expect(box).toContainText("كيف تصلحها");
  await expect(box.getByTestId("flow-explain-goto")).toBeVisible();
  await expect(page.getByTestId("ai-flow-dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);
});

test("publish is blocked while there are errors: opens the issues list with a message, no publish panel", async ({ page }) => {
  await seed(page, brokenDoc());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-publications").click();
  await expect(page.getByTestId("flow-issues-panel")).toBeVisible();
  await expect(page.getByTestId("flow-publish-blocked")).toHaveText("أصلح المشاكل قبل النشر");
  await expect(page.getByRole("dialog", { name: "نشر التدفق" })).toHaveCount(0);
});

test("after fixing the errors, publish opens the panel (warnings do not block)", async ({ page }) => {
  test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");
  await mockActivation(page, { active: null, calls: [] });
  await seed(page, brokenDoc());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-publications").click();
  await rows(page).filter({ hasText: "بلا وجهة" }).getByTestId("flow-issue-fix").click();
  await expect(page.locator("[data-severity=error]")).toHaveCount(0);
  await expect(page.locator("[data-severity=warning]").first()).toBeVisible(); // implicit-end warnings remain
  await expect(page.getByTestId("flow-publish-blocked")).toHaveCount(0);
  await page.getByRole("button", { name: "إغلاق الفحص" }).click();
  await page.getByTestId("flow-publications").click();
  await expect(page.getByRole("dialog", { name: "نشر التدفق" })).toBeVisible();
});

test("390px: issues list with actions fits the screen (screenshot)", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, brokenDoc());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-publications").click();
  const panel = page.getByTestId("flow-issues-panel");
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  if (process.env.ISSUES_SHOT) await page.screenshot({ path: process.env.ISSUES_SHOT });
});
