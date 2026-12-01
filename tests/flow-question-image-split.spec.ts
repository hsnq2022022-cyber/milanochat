import { test, expect, type Page } from "@playwright/test";
import { MOCK_HOST, mockActivation } from "./flowActivationMock";

/**
 * A question carrying an image that cannot be ONE image card (here: 4 buttons) is a publish-blocking error with a
 * one-click fix (image moves to a message before it). A supported card (one image, <= 3 buttons, text <= 80) is not
 * an error: the node shows the image with the buttons under it.
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-question-image-split.spec.ts
 */
const LIB = "social_flow_library_v1";
const IMG = "https://mock.supabase.test/storage/v1/object/public/flow-media/u1/0f8c2b1e-1111-4222-8333-444455556666.webp";
const base = (kind: string, title: string, extra: Record<string, unknown> = {}) => ({
  kind, title, text: "", image: "", options: [], contentBlocks: [], platform: "instagram", keywords: "", triggerMode: "message",
  commentScope: "all", commentPostId: "", commentMatchType: "any", publicReplyText: "", inputMode: "buttons", inputField: "response",
  conditionField: "message", operator: "contains", conditionValue: "", delayValue: 1, delayUnit: "minutes", actionType: "tag",
  actionValue: "", gotoNode: "", requestMethod: "GET", requestUrl: "", ...extra,
});
const node = (id: string, y: number, data: Record<string, unknown>) => ({ id, type: "flowNode", position: { x: 0, y }, data });
const edge = (id: string, source: string, target: string, sourceHandle = "next") =>
  ({ id, type: "flowEdge", source, target, sourceHandle, targetHandle: "in", data: { label: "" } });
const doc = (buttons = 4) => {
  const ids = ["a", "b", "c", "d"].slice(0, buttons);
  const labels: Record<string, string> = { a: "أ", b: "ب", c: "ج", d: "د" };
  return {
    version: 3, name: "سؤال بصورة",
    nodes: [
      node("s", 0, base("trigger", "بداية")),
      node("q", 250, base("question", "الخيارات", { text: "اختار", contentBlocks: [{ id: "i1", type: "image", url: IMG }],
        options: ids.map(id => ({ id, label: labels[id] })) })),
      ...ids.map(id => node("r" + id, 500, base("end", "نهاية " + labels[id]))),
    ],
    edges: [edge("e0", "s", "q"), ...ids.map((id, i) => edge("e" + (i + 1), "q", "r" + id, id))],
  };
};
const seed = (page: Page, d: unknown) =>
  page.addInitScript(([k, lib]) => { if (!localStorage.getItem(k as string)) localStorage.setItem(k as string, JSON.stringify(lib)); }, [LIB, { activeFlowId: "f", flows: [{ id: "f", doc: d }] }]);
const rows = (page: Page) => page.getByTestId("flow-issue-row");

test("image question that cannot be one card (4 buttons): error blocks publish, fix moves the image to a message before it", async ({ page }) => {
  test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");
  await mockActivation(page, { active: null, calls: [] });
  await seed(page, doc());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-publications").click();
  await expect(page.getByTestId("flow-publish-blocked")).toHaveText("أصلح المشاكل قبل النشر");
  const row = rows(page).filter({ hasText: "لا يمكن إرسال صورة داخل سؤال" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("الخيارات");
  await row.getByTestId("flow-issue-fix").click();
  await expect(rows(page).filter({ hasText: "لا يمكن إرسال صورة داخل سؤال" })).toHaveCount(0);
  await expect(page.locator("[data-severity=error]")).toHaveCount(0);
  await expect(page.getByTestId("flow-publish-blocked")).toHaveCount(0);
  await page.getByRole("button", { name: "إغلاق الفحص" }).click();
  await page.getByTestId("flow-publications").click();
  await expect(page.getByRole("dialog", { name: "نشر التدفق" })).toBeVisible();
});

test("supported image card question (one image, 3 buttons): card preview with the buttons under it, no error, publish not blocked", async ({ page }) => {
  test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");
  await mockActivation(page, { active: null, calls: [] });
  await seed(page, doc(3));
  await page.goto("/milanochat/#/flows");
  const card = page.getByTestId("rich-question-card");
  await expect(card).toHaveCount(1);
  await expect(card.locator("img")).toHaveAttribute("src", IMG);
  await expect(card).toContainText("اختار");
  await expect(page.getByTestId("rich-question-card-label")).toHaveText("بطاقة صورة مع أزرار · Image card with buttons");
  const buttons = page.getByTestId("rich-question-buttons");
  await expect(buttons).toContainText("أ");
  await expect(buttons).toContainText("ب");
  await expect(buttons).toContainText("ج");
  // Buttons sit under the card (ManyChat look).
  const cardBox = (await card.boundingBox())!, buttonsBox = (await buttons.boundingBox())!;
  expect(buttonsBox.y).toBeGreaterThan(cardBox.y + cardBox.height - 1);
  await page.getByTestId("flow-publications").click();
  await expect(page.getByTestId("flow-publish-blocked")).toHaveCount(0);
  await expect(rows(page).filter({ hasText: "لا يمكن إرسال صورة داخل سؤال" })).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "نشر التدفق" })).toBeVisible();
});
