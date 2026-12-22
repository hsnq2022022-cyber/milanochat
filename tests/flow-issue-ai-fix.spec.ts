import { test, expect, type Page } from "@playwright/test";
import { MOCK_HOST, mockActivation } from "./flowActivationMock";

/**
 * "أصلحه لي": AI proposes a text change to one step; nothing changes until the user confirms.
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-issue-ai-fix.spec.ts
 */
test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");
const URL_ = process.env.VITE_SUPABASE_URL ?? "";
const base = (kind: string, title: string, extra: Record<string, unknown> = {}) => ({
  kind, title, text: "", image: "", options: [], contentBlocks: [], platform: "instagram", keywords: "", triggerMode: "keyword",
  commentScope: "all", commentPostId: "", commentMatchType: "any", publicReplyText: "", inputMode: "buttons", inputField: "response",
  conditionField: "message", operator: "contains", conditionValue: "", delayValue: 1, delayUnit: "minutes", actionType: "tag",
  actionValue: "", gotoNode: "", requestMethod: "GET", requestUrl: "", ...extra,
});
const doc = {
  version: 3, name: "فحص",
  nodes: [
    { id: "s", type: "flowNode", position: { x: 0, y: 0 }, data: base("trigger", "بداية", { keywords: "hi" }) },
    { id: "m", type: "flowNode", position: { x: 0, y: 200 }, data: base("message", "الترحيب") },
  ],
  edges: [{ id: "e1", type: "flowEdge", source: "s", target: "m", sourceHandle: "next", targetHandle: "in", data: { label: "" } }],
};
async function open(page: Page, fix: unknown, calls: Array<Record<string, unknown>>) {
  await mockActivation(page, { active: null, calls: [] });
  await page.route(`${URL_}/**`, async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const json = (b: unknown) => route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(b) });
    if (path.endsWith("/generate-flow")) { calls.push(req.postDataJSON()); return json({ ok: true, fix, credits_charged: 2 }); }
    if (path.endsWith("/auth/v1/user")) return json({ id: "u1", aud: "authenticated", role: "authenticated", email: "t@example.test", app_metadata: {}, user_metadata: {}, created_at: "2024-01-01T00:00:00Z" });
    if (path.endsWith("/rest/v1/tenants")) return json({ id: "33333333-3333-4333-8333-333333333333" });
    return route.fallback();
  });
  await page.addInitScript((lib) => { if (!localStorage.getItem("social_flow_library_v1")) localStorage.setItem("social_flow_library_v1", lib); },
    JSON.stringify({ activeFlowId: "f", flows: [{ id: "f", doc }] }));
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-issues").click();
  await page.getByTestId("flow-issue-row").filter({ hasText: "فارغ" }).getByTestId("flow-issue-explain").click();
}

test("proposal is previewed and applied only after confirming; the error disappears", async ({ page }) => {
  const calls: Array<Record<string, unknown>> = [];
  await open(page, { patch: { text: "أهلاً بك" }, summary: "أضفت نص ترحيب." }, calls);
  await page.getByTestId("flow-ai-fix").click();
  const preview = page.getByTestId("flow-ai-fix-preview");
  await expect(preview).toContainText("(فارغ)");
  await expect(preview).toContainText("أهلاً بك");
  expect(calls).toHaveLength(1);
  expect(calls[0].mode).toBe("fix");
  await expect(page.locator("[data-severity=error]")).not.toHaveCount(0); // not applied yet
  await page.getByTestId("flow-ai-fix-apply").click();
  await expect(page.getByTestId("flow-issue-explanation")).toHaveCount(0);
  await expect(page.locator("[data-severity=error]")).toHaveCount(0);
});

test("empty patch: shows the summary and offers nothing to apply", async ({ page }) => {
  await open(page, { patch: {}, summary: "هذه المشكلة تحتاج توصيل الخطوات يدوياً." }, []);
  await page.getByTestId("flow-ai-fix").click();
  await expect(page.getByTestId("flow-ai-fix-preview")).toContainText("لم يُخصم رصيد");
  await expect(page.getByTestId("flow-ai-fix-apply")).toHaveCount(0);
});
