import { test, expect, type Page } from "@playwright/test";
import { MOCK_HOST, mockActivation } from "./flowActivationMock";

/**
 * «تعديل التدفق الحالي»: a proposal is previewed; the flow changes only after confirming.
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-ai-edit.spec.ts
 */
test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");
const URL_ = process.env.VITE_SUPABASE_URL ?? "";

async function open(page: Page, edit: unknown, calls: Array<Record<string, unknown>>) {
  await mockActivation(page, { active: null, calls: [] });
  await page.route(`${URL_}/**`, async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const json = (b: unknown) => route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(b) });
    if (path.endsWith("/generate-flow")) { calls.push(req.postDataJSON()); return json({ ok: true, edit, credits_charged: 3 }); }
    if (path.endsWith("/auth/v1/user")) return json({ id: "u1", aud: "authenticated", role: "authenticated", email: "t@example.test", app_metadata: {}, user_metadata: {}, created_at: "2024-01-01T00:00:00Z" });
    if (path.endsWith("/rest/v1/tenants")) return json({ id: "33333333-3333-4333-8333-333333333333" });
    return route.fallback();
  });
  await page.goto("/milanochat/#/flows");
  await expect(page.locator(".react-flow__node")).toHaveCount(6);
  await page.getByTestId("ai-flow-fab").click();
  await page.getByTestId("ai-tab-edit").click();
  await page.getByTestId("ai-edit-prompt").fill("غيّر عنوان الخطوة الأولى");
  await page.getByTestId("ai-edit-submit").click();
}

test("proposal is previewed and applied only after confirming; no step is added or removed", async ({ page }) => {
  const calls: Array<Record<string, unknown>> = [];
  await open(page, { ops: [{ op: "update", ref: "s2", title: "عنوان جديد" }], summary: "غيّرت العنوان." }, calls);
  await expect(page.getByTestId("ai-edit-preview")).toContainText("عنوان جديد");
  expect(calls[0].mode).toBe("edit");
  await expect(page.locator(".react-flow__node").filter({ hasText: "عنوان جديد" })).toHaveCount(0);
  await page.getByTestId("ai-edit-apply").click();
  await expect(page.getByTestId("ai-flow-dialog")).toHaveCount(0);
  await expect(page.locator(".react-flow__node").filter({ hasText: "عنوان جديد" })).toHaveCount(1);
  await expect(page.locator(".react-flow__node")).toHaveCount(6);
});

test("nothing to change: says so, not charged, nothing to apply", async ({ page }) => {
  await open(page, { ops: [], summary: "لا أستطيع حذف الخطوات." }, []);
  await expect(page.getByTestId("ai-edit-nothing")).toContainText("لم يُخصم رصيد");
  await expect(page.getByTestId("ai-edit-apply")).toHaveCount(0);
});
