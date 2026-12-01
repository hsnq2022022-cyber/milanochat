import { test, expect, type Page } from "@playwright/test";
import { CUSTOMER_ACTIONS, operatorActionCalls } from "./flowActivationMock";

/**
 * Unlocked account (every capability the runtime supports is available): the editor shows
 * no "غير متاح لحسابك" warnings or capability badges (image and button steps included),
 * publishing reports live without the generic "بعض ميزاته غير متاحة لحسابك بعد" sentence,
 * and the publish panel's AI note follows the selected account's ai_enabled (Flow-only).
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-publish-unlock-ui.spec.ts
 */
const URL_ = process.env.VITE_SUPABASE_URL ?? "";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const FAKE_JWT = `${b64({ alg: "none" })}.${b64({ sub: "u1", exp: 4102444800, role: "authenticated" })}.sig`;
test.skip(!URL_.startsWith("http://mock."), "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");

const ALL = ["trigger_message", "keyword_trigger", "message_scope", "comment_trigger", "public_reply", "private_reply", "text", "media_image",
  "buttons", "website_buttons", "typed_question", "delay", "conditions", "variables", "randomizer", "goto", "internal_actions", "ai_step", "multi_step", "unsupported_block"];
const unlocked = Object.fromEntries(ALL.map((c) => [c, c === "unsupported_block" ? { available: false, reason: "not_supported" } : { available: true, reason: null }]));
const GENERIC = "بعض ميزاته غير متاحة لحسابك بعد";

async function mock(page: Page, opts: { aiEnabled?: boolean; publish?: "live" | "media_off" } = {}) {
  const calls: any[] = [];
  const ref = new URL(URL_).hostname.split(".")[0];
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [`sb-${ref}-auth-token`, JSON.stringify({
    access_token: FAKE_JWT, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800,
    user: { id: "u1", aud: "authenticated", role: "authenticated", email: "t@example.test", app_metadata: {}, user_metadata: {}, created_at: "2024-01-01T00:00:00Z" } })]);
  await page.route(`${URL_}/**`, async (route) => {
    const req = route.request();
    const cors = { "access-control-allow-origin": "*" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    const reply = (b: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(b) });
    if (!new URL(req.url()).pathname.endsWith("/flow-publication")) return reply({});
    const b = req.postDataJSON?.() ?? {};
    calls.push(b);
    if (!CUSTOMER_ACTIONS.includes(b.action)) return reply({ ok: false, error: "Operator access required" }, 403);
    switch (b.action) {
      case "operator_status": return reply({ ok: true, operator: false });
      case "accounts": return reply({ ok: true, accounts: [{ id: ACCOUNT, platform: "instagram", is_active: true, canActivate: true,
        ...(opts.aiEnabled === undefined ? {} : { ai_enabled: opts.aiEnabled }) }] });
      case "capabilities": return reply({ ok: true, platform: "instagram", capabilities: unlocked, canPublish: { basic: true, advanced: true, comments: true } });
      case "publish_live":
        if (opts.publish === "media_off") return reply({ ok: true, status: "saved_not_live", revision: 3, reason: "media_off", message: "تم حفظ التدفق، لكنه غير مفعّل لأن إرسال الصور غير مفعّل بعد." });
        return reply({ ok: true, status: "live", revision: 3 });
      default: return reply({ ok: false, error: "unexpected" });
    }
  });
  return calls;
}
/** Trigger -> image message -> button question (two step buttons), editor-shaped. */
const preloadRichFlow = (page: Page) => page.addInitScript(() => {
  const doc = { version: 3, name: "rich", nodes: [
    { id: "s", type: "flowNode", position: { x: 0, y: 0 }, data: { kind: "trigger", title: "t", text: "", keywords: "", triggerMode: "message", platform: "instagram" } },
    { id: "m", type: "flowNode", position: { x: 0, y: 220 }, data: { kind: "message", title: "صورة", text: "تفضل", image: "", options: [],
      contentBlocks: [{ id: "b1", type: "image", url: "https://abcd1234.supabase.co/storage/v1/object/public/flow-media/u1/a.png" }] } },
    { id: "q", type: "flowNode", position: { x: 0, y: 440 }, data: { kind: "question", title: "اختيار", text: "اختر", image: "", contentBlocks: [], inputMode: "buttons",
      options: [{ id: "o1", label: "نعم", buttonType: "button" }, { id: "o2", label: "لا", buttonType: "button" }] } }],
    edges: [{ id: "e1", source: "s", target: "m", sourceHandle: "next", targetHandle: "in" }, { id: "e2", source: "m", target: "q", sourceHandle: "next", targetHandle: "in" }] };
  if (!localStorage.getItem("unlock-spec-loaded")) { localStorage.setItem("social_flow_reactflow_v3", JSON.stringify(doc)); localStorage.setItem("unlock-spec-loaded", "1"); }
});

test("unlocked account: image and button steps carry no capability badge or 'غير متاح لحسابك' notice", async ({ page }) => {
  await preloadRichFlow(page);
  const calls = await mock(page, { aiEnabled: false });
  await page.goto("/milanochat/#/flows");
  await expect.poll(() => calls.some((c) => c.action === "capabilities" && c.accountId === ACCOUNT)).toBe(true);
  await expect(page.locator('.fs-node[data-kind="message"]')).toBeVisible();
  await expect(page.locator('.fs-node[data-kind="question"]')).toBeVisible();
  await expect(page.getByTestId("node-capability-badge")).toHaveCount(0);
  await expect(page.getByTestId("capability-account-notice")).toHaveCount(0);
  await page.locator('.fs-node[data-kind="message"]').click();
  await expect(page.getByTestId("step-capability-notice")).toHaveCount(0);
  await expect(page.getByText("غير متاح لحسابك")).toHaveCount(0);
  // Only the structurally unsupported HTTP step is unavailable in the palette.
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "فتح إضافة خطوة" }).click();
  await expect(page.getByTestId("add-step-menu").locator('[data-testid^="pal-gate-"]')).toHaveCount(1);
  await expect(page.getByTestId("pal-gate-request")).toBeVisible();
  expect(operatorActionCalls(calls)).toEqual([]);
});

test("publish panel, Flow-only account (ai_enabled=false): AI-off note, live result, no generic warning", async ({ page }) => {
  const calls = await mock(page, { aiEnabled: false });
  page.on("dialog", (d) => void d.accept());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-publications").click();
  const dialog = page.getByRole("dialog", { name: "نشر التدفق" });
  const note = dialog.getByTestId("flow-chatbot-note");
  await expect(note).toHaveAttribute("data-ai", "off");
  await expect(note).toHaveText("المساعد الذكي متوقف لهذا الحساب، والتدفق يتولى جميع الردود.");
  await expect(dialog.getByText("يستمر المساعد الذكي")).toHaveCount(0);
  await expect(dialog.getByText(GENERIC)).toHaveCount(0);
  await dialog.getByTestId("flow-publish").click();
  await expect(dialog.getByText("تم نشر التدفق وهو يعمل الآن.")).toBeVisible();
  await expect(dialog.getByText(GENERIC)).toHaveCount(0);
  expect(calls.filter((c) => c.action === "publish_live")).toHaveLength(1);
  expect(operatorActionCalls(calls)).toEqual([]);
});

for (const aiEnabled of [true, undefined]) {
  test(`publish panel, AI on (ai_enabled=${aiEnabled}): the previous note is unchanged`, async ({ page }) => {
    await mock(page, { aiEnabled });
    await page.goto("/milanochat/#/flows");
    await page.getByTestId("flow-publications").click();
    const note = page.getByRole("dialog", { name: "نشر التدفق" }).getByTestId("flow-chatbot-note");
    await expect(note).toHaveAttribute("data-ai", "on");
    await expect(note).toContainText("يستمر المساعد الذكي في الرد");
    await expect(note).toHaveAttribute("title", /The AI chatbot keeps answering/);
  });
}

test("a genuinely unavailable feature shows its own specific reason, not the generic sentence", async ({ page }) => {
  await mock(page, { aiEnabled: false, publish: "media_off" });
  page.on("dialog", (d) => void d.accept());
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-publications").click();
  const dialog = page.getByRole("dialog", { name: "نشر التدفق" });
  await dialog.getByTestId("flow-publish").click();
  await expect(dialog.getByText("تم حفظ التدفق، لكنه غير مفعّل لأن إرسال الصور غير مفعّل بعد.")).toBeVisible();
  await expect(dialog.getByText(GENERIC)).toHaveCount(0);
  await expect(dialog.getByText("media_off")).toHaveCount(0);
});
