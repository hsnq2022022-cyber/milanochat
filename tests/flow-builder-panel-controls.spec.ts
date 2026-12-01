import { test, expect, type Page } from "@playwright/test";
import { MOCK_HOST, mockActivation, type ActivationServer } from "./flowActivationMock";
import { openOperatorPublications } from "./flowHeader";

/**
 * F-4c: previously uncovered controls of the publication panel (docs/audits/F-4-builder-ui.md).
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-builder-panel-controls.spec.ts
 * The shared fake `flow-publication` server (flowActivationMock) has no `read` / `publish_live`; this spec
 * layers a LATER route on top that answers only those two and falls back to the shared mock for everything else.
 */
test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");

const URL_ = process.env.VITE_SUPABASE_URL ?? "";
const ACCOUNT = "22222222-2222-4222-8222-222222222222";
const LOCAL_KEY = "default";
const LIB = "social_flow_library_v1";
const ALL = ["trigger_message", "keyword_trigger", "message_scope", "comment_trigger", "public_reply", "private_reply", "text", "media_image",
  "buttons", "website_buttons", "typed_question", "delay", "conditions", "variables", "randomizer", "goto", "internal_actions", "ai_step", "multi_step", "unsupported_block"];
const BASIC = new Set(["trigger_message", "keyword_trigger", "message_scope", "text", "conditions"]);
const capabilities = Object.fromEntries(ALL.map((c) => [c, BASIC.has(c) ? { available: true, reason: null } : { available: false, reason: "advanced_not_enabled" }]));
const seedNode = (id: string, kind: string, y: number, extra: Record<string, unknown> = {}) =>
  ({ id, type: "flowNode", position: { x: 0, y }, data: { kind, title: kind, text: "", ...extra } });
const REVISION_DOC = {
  version: 3, name: "نسخة منشورة للاختبار",
  nodes: [seedNode("s", "trigger", 0, { keywords: "hi", triggerMode: "keyword", platform: "instagram" }), seedNode("m", "message", 200, { text: "رسالة من الإصدار المنشور" })],
  edges: [{ id: "e1", source: "s", target: "m", sourceHandle: "next", targetHandle: "in" }],
};

type Extra = { reads: Array<Record<string, any>>; publishes: Array<Record<string, any>> };
async function setup(page: Page, o: Partial<ActivationServer> = {}) {
  const server: ActivationServer = { operator: true, active: 2, items: [3, 2], capabilities, calls: [], ...o };
  const extra: Extra = { reads: [], publishes: [] };
  await mockActivation(page, server);
  await page.route(`${URL_}/**`, async (route) => {
    const req = route.request();
    if (req.method() !== "POST" || !new URL(req.url()).pathname.endsWith("/flow-publication")) return route.fallback();
    const body = req.postDataJSON?.() ?? {};
    const cors = { "access-control-allow-origin": "*" };
    const reply = (b: unknown) => route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(b) });
    if (body.action === "read") { extra.reads.push(body); return reply({ ok: true, document: REVISION_DOC }); }
    if (body.action === "publish_live") { extra.publishes.push(body); return reply({ ok: true, status: "live", revision: 9 }); }
    return route.fallback();
  });
  page.on("dialog", (d) => void d.accept());
  await page.goto("/milanochat/#/flows");
  await expect.poll(() => server.calls.some((c) => c.action === "operator_status")).toBe(true);
  return { server, extra };
}
const operatorPanel = async (page: Page) => {
  await openOperatorPublications(page); // operators: "⋯ > Advanced versions > Manage published revisions"
  const dialog = page.getByRole("dialog", { name: "الإصدارات المنشورة" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("combobox").first().selectOption(ACCOUNT);
  return dialog;
};
const flowsInLibrary = async (page: Page) => { await page.waitForTimeout(950); return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).flows.length, LIB); };

test("customer publish panel: the close button dismisses it", async ({ page }) => {
  await setup(page, { operator: false });
  await page.getByTestId("flow-publications").click();
  const dialog = page.getByRole("dialog", { name: "نشر التدفق" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "إغلاق" }).click();
  await expect(dialog).toHaveCount(0);
});

test("operator panel: the close button dismisses it", async ({ page }) => {
  await setup(page);
  await openOperatorPublications(page);
  const dialog = page.getByRole("dialog", { name: "الإصدارات المنشورة" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "إغلاق" }).click();
  await expect(dialog).toHaveCount(0);
});

test("operator panel: choosing another published flow disables local publish; choosing the local flow re-enables it", async ({ page }) => {
  await setup(page, { flows: { flow_a: [3, 2] }, active: null });
  const dialog = await operatorPanel(page);
  const publish = dialog.getByTestId("flow-publish");
  const flowSelect = dialog.getByRole("combobox").nth(1);
  await expect(flowSelect).toBeVisible();
  await expect(publish).toBeEnabled();
  await flowSelect.selectOption("flow_a");
  await expect(dialog.getByText("إدارة تدفق منشور")).toBeVisible();
  await expect(publish).toBeDisabled();
  await flowSelect.selectOption(LOCAL_KEY);
  await expect(dialog.getByText("إدارة تدفق منشور")).toHaveCount(0);
  await expect(publish).toBeEnabled();
});

test("operator panel: Publish sends exactly one publish_live for the local flow and reports it live", async ({ page }) => {
  const { extra } = await setup(page, { active: null });
  const dialog = await operatorPanel(page);
  await dialog.getByTestId("flow-publish").click();
  await expect(dialog.getByRole("status").filter({ hasText: "تم نشر التدفق وهو يعمل الآن" })).toBeVisible();
  expect(extra.publishes).toHaveLength(1);
  expect(extra.publishes[0]).toMatchObject({ action: "publish_live", accountId: ACCOUNT, flowKey: LOCAL_KEY });
  expect(extra.publishes[0].document?.version).toBe(3);
});

test("operator panel: 'Copy safe readiness report' copies a report with no identifiers and confirms", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await setup(page);
  const dialog = await operatorPanel(page);
  await dialog.getByTestId("flow-readiness-check").click();
  await expect(dialog.getByTestId("flow-readiness-report")).toBeVisible();
  await dialog.getByTestId("flow-copy-readiness").click();
  await expect(dialog.getByRole("status").filter({ hasText: "تم نسخ تقرير الجاهزية" })).toBeVisible();
  const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(Object.keys(copied)).toEqual(expect.arrayContaining(["kind", "configured", "missing"]));
  expect(JSON.stringify(copied)).not.toContain(ACCOUNT);
});

test("operator panel: 'Preview' reads the revision, opens the simulator, and writes nothing locally", async ({ page }) => {
  const { extra, server } = await setup(page);
  const dialog = await operatorPanel(page);
  await dialog.getByRole("button", { name: "عرض الإصدارات" }).click();
  const before = await flowsInLibrary(page);
  await dialog.getByTestId("preview-published-revision-3").click();
  await expect(page.getByTestId("flow-simulator")).toBeVisible();
  await expect(dialog).toHaveCount(0);
  expect(extra.reads).toEqual([expect.objectContaining({ action: "read", accountId: ACCOUNT, flowKey: LOCAL_KEY, revision: 3 })]);
  expect(await flowsInLibrary(page)).toBe(before);
  expect(server.calls.filter((c) => ["activate", "deactivate", "publish_live"].includes(c.action))).toEqual([]);
  expect(extra.publishes).toEqual([]);
});

test("operator panel: 'Import as local copy' adds a new local flow and keeps the open one", async ({ page }) => {
  const { extra } = await setup(page);
  const dialog = await operatorPanel(page);
  await dialog.getByRole("button", { name: "عرض الإصدارات" }).click();
  const before = await flowsInLibrary(page);
  await dialog.getByRole("button", { name: "استيراد كنسخة محلية" }).first().click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".fs-toast")).toContainText("تم استيراد الإصدار المنشور كنسخة محلية جديدة");
  expect(extra.reads).toHaveLength(1);
  expect(await flowsInLibrary(page)).toBe(before + 1);
  await expect(page.getByRole("textbox", { name: "اسم التدفق" })).toHaveValue("نسخة منشورة للاختبار");
  const names = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).flows.map((f: any) => f.doc.name), LIB);
  expect(names).toHaveLength(before + 1);
  expect(names.filter((n: string) => n === "نسخة منشورة للاختبار")).toHaveLength(1);
});
