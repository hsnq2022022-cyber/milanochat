import { test, expect, type Page } from "@playwright/test";
import { moreAction, openMore } from "./flowHeader";
import { MOCK_HOST } from "./flowActivationMock";

/**
 * F-4b: Builder guards (duplicate cap, paste cap, single trigger, cloud-draft messages,
 * restore tooltip, unsaved-work warnings). The cloud-draft specs need the fake Supabase host:
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-builder-guards.spec.ts
 */
const LIB = "social_flow_library_v1";
const seedNode = (id: string, kind: string, y: number, extra: Record<string, unknown> = {}) =>
  ({ id, type: "flowNode", position: { x: 0, y }, data: { kind, title: kind, text: "", ...extra } });
const seedDoc = (name: string) => ({
  version: 3, name,
  nodes: [seedNode("s", "trigger", 0, { keywords: "hi", triggerMode: "keyword", platform: "instagram" }), seedNode("m", "message", 200, { text: "مرحبا" })],
  edges: [{ id: "e1", source: "s", target: "m", sourceHandle: "next", targetHandle: "in" }],
});
const seedLibrary = (count: number) => ({
  activeFlowId: "f0",
  flows: Array.from({ length: count }, (_, i) => ({ id: "f" + i, doc: seedDoc("تدفق " + i) })),
});
const toast = (page: Page) => page.locator(".fs-toast");
const triggers = (page: Page) => page.locator('.react-flow__node:has([data-kind="trigger"])');

test("duplicate flow at the 30-flow cap shows the limit error, not success, and adds nothing", async ({ page }) => {
  await page.addInitScript(([k, lib]) => localStorage.setItem(k as string, JSON.stringify(lib)), [LIB, seedLibrary(30)]);
  await page.goto("/milanochat/#/flows");
  await moreAction(page, "نسخ التدفق");
  await expect(toast(page)).toContainText("تعذّر نسخ التدفق");
  await expect(toast(page)).toContainText("30");
  await expect(toast(page)).not.toContainText("تم إنشاء نسخة");
  await page.waitForTimeout(900);
  const count = await page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).flows.length, LIB);
  expect(count).toBe(30);
});

test("duplicate flow below the cap still succeeds", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await moreAction(page, "نسخ التدفق");
  await expect(toast(page)).toContainText("تم إنشاء نسخة مستقلة من التدفق");
});

test("Ctrl+V at the 100-step cap shows the cap message and adds nothing", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await page.locator(".react-flow__node").nth(1).click();
  await page.keyboard.press("Control+c");
  const start = await page.locator(".react-flow__node").count();
  for (let i = 0; i < 100 - start; i++) await page.keyboard.press("Control+v");
  await expect(page.locator(".react-flow__node")).toHaveCount(100);
  await expect(toast(page)).toContainText("تم لصق العقدة");
  await page.keyboard.press("Control+v");
  await expect(toast(page)).toContainText("الحد الأقصى 100 خطوة");
  await expect(toast(page)).not.toContainText("تم لصق العقدة");
  await expect(page.locator(".react-flow__node")).toHaveCount(100);
});

test("Ctrl+D at the 100-step cap is also refused", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await page.locator(".react-flow__node").nth(1).click();
  const start = await page.locator(".react-flow__node").count();
  for (let i = 0; i < 100 - start; i++) await page.keyboard.press("Control+d");
  await expect(page.locator(".react-flow__node")).toHaveCount(100);
  await page.keyboard.press("Control+d");
  await expect(toast(page)).toContainText("الحد الأقصى 100 خطوة");
  await expect(page.locator(".react-flow__node")).toHaveCount(100);
});

test("Ctrl+V / Ctrl+D of the start step never create a second trigger; ordinary steps still paste", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await expect(triggers(page)).toHaveCount(1);
  const total = await page.locator(".react-flow__node").count();
  await triggers(page).first().click();
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect(toast(page)).toContainText("توجد بداية واحدة بالفعل");
  await page.keyboard.press("Control+d");
  await expect(toast(page)).toContainText("توجد بداية واحدة بالفعل");
  await expect(triggers(page)).toHaveCount(1);
  await expect(page.locator(".react-flow__node")).toHaveCount(total);
  // regression: a non-trigger step is unaffected by the guard
  await page.locator(".react-flow__node:not(:has([data-kind=\"trigger\"]))").first().click();
  await page.keyboard.press("Control+d");
  await expect(page.locator(".react-flow__node")).toHaveCount(total + 1);
  await expect(triggers(page)).toHaveCount(1);
});

/* ---- unsaved work (browser autosave forced to fail so the state is deterministic) ---- */
async function breakAutosave(page: Page) {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === "social_flow_reactflow_v3" || k === "social_flow_library_v1") throw new DOMException("quota", "QuotaExceededError");
      return original.call(this, k, v);
    };
  });
}
const fireBeforeUnload = (page: Page) =>
  page.evaluate(() => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });

test("unsaved edits (autosave failed): beforeunload is armed and the back link asks before leaving", async ({ page }) => {
  await breakAutosave(page);
  await page.goto("/milanochat/#/flows");
  expect(await fireBeforeUnload(page)).toBe(false); // nothing edited yet -> no warning
  await page.locator(".react-flow__node").nth(1).click();
  await page.keyboard.press("Control+d");
  await expect(page.locator(".fs-status.is-failed")).toBeVisible();
  expect(await fireBeforeUnload(page)).toBe(true);

  const messages: string[] = [];
  let accept = false;
  page.on("dialog", (d) => { messages.push(d.message()); void (accept ? d.accept() : d.dismiss()); });
  await page.getByRole("link", { name: "رجوع" }).click();
  expect(messages.at(-1)).toContain("تغييرات غير محفوظة");
  expect(page.url()).toContain("#/flows"); // dismissed: still in the builder
  accept = true;
  await page.getByRole("link", { name: "رجوع" }).click();
  await expect.poll(() => page.url()).not.toContain("#/flows");
});

test("a freshly opened, untouched flow never warns (automatic first layout is not an edit), even when autosave is broken", async ({ page }) => {
  await breakAutosave(page);
  await page.goto("/milanochat/#/flows");
  await expect(page.locator(".react-flow__node").first()).toBeVisible();
  expect(await fireBeforeUnload(page)).toBe(false);
  let prompted = false;
  page.on("dialog", (d) => { prompted = true; void d.dismiss(); });
  await page.getByRole("link", { name: "رجوع" }).click();
  await expect.poll(() => page.url()).not.toContain("#/flows");
  expect(prompted).toBe(false);
});

test("saved work: no beforeunload warning and no leave prompt", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await page.locator(".react-flow__node").nth(1).click();
  await page.keyboard.press("Control+d");
  // The header shows no "saved" badge any more; the autosave state is still observable.
  await expect(page.getByTestId("flow-header")).toHaveAttribute("data-save-state", "saved");
  await expect(page.getByTestId("flow-save-warning")).toHaveCount(0);
  expect(await fireBeforeUnload(page)).toBe(false);
  let prompted = false;
  page.on("dialog", (d) => { prompted = true; void d.accept(); });
  await page.getByRole("link", { name: "رجوع" }).click();
  await expect.poll(() => page.url()).not.toContain("#/flows");
  expect(prompted).toBe(false);
});

/* ---- cloud drafts (fake Supabase host) ---- */
test.describe("cloud drafts", () => {
  test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");
  const URL_ = process.env.VITE_SUPABASE_URL ?? "";
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const JWT = `${b64({ alg: "none" })}.${b64({ sub: "u1", exp: 4102444800, role: "authenticated" })}.sig`;
  const USER = { id: "u1", aud: "authenticated", role: "authenticated", email: "t@example.test", app_metadata: {}, user_metadata: {}, created_at: "2024-01-01T00:00:00Z" };

  async function mockCloud(page: Page, o: { drafts?: unknown[]; insertError?: { status: number; code: string } } = {}) {
    const ref = new URL(URL_).hostname.split(".")[0];
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
      `sb-${ref}-auth-token`,
      JSON.stringify({ access_token: JWT, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800, user: USER }),
    ]);
    await page.route(`${URL_}/**`, async (route) => {
      const req = route.request(), path = new URL(req.url()).pathname, cors = { "access-control-allow-origin": "*" };
      const reply = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) });
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
      if (path.endsWith("/auth/v1/user")) return reply(200, USER);
      if (path.endsWith("/rest/v1/tenants")) return reply(200, { id: "t1" });
      if (path.endsWith("/rest/v1/automation_flow_drafts")) {
        if (req.method() === "GET") return reply(200, o.drafts ?? []);
        if (o.insertError) return reply(o.insertError.status, { code: o.insertError.code, message: "raw server text", details: null, hint: null });
        return reply(201, { draft_revision: 1 });
      }
      if (path.endsWith("/flow-publication")) return reply(200, { ok: true, operator: false, accounts: [] });
      return reply(200, {});
    });
  }
  const cloudRow = (key: string, name: string) => ({ flow_key: key, name, document: seedDoc(name), draft_revision: 3, updated_at: "2026-11-01T10:00:00Z" });
  async function openPanel(page: Page) {
    await (await openMore(page)).getByTestId("flow-cloud-drafts").click();
    const dialog = page.getByRole("dialog", { name: "المسودات السحابية" });
    await dialog.getByRole("button", { name: "عرض المسودات السحابية" }).click();
    await expect(dialog.getByText("الصالح:")).toBeVisible();
    return dialog;
  }

  for (const [label, status, code, expected, raw] of [
    ["permission denied", 403, "42501", "ليست لديك صلاحية الحفظ السحابي", "permission_denied"],
    ["storage not provisioned", 404, "PGRST205", "غير مُجهّز", "not_provisioned"],
    ["any other failure", 500, "XX000", "تعذّر الحفظ السحابي. حاول مرة أخرى", "error"],
  ] as const) {
    test(`cloud save ${label}: human message, no raw code`, async ({ page }) => {
      await mockCloud(page, { insertError: { status, code } });
      await page.goto("/milanochat/#/flows");
      const dialog = await openPanel(page);
      page.on("dialog", (d) => void d.accept());
      await dialog.getByRole("button", { name: "حفظ التدفق الحالي سحابيًا" }).click();
      const note = dialog.getByRole("status");
      await expect(note).toContainText(expected);
      await expect(note).not.toContainText(raw);
      await expect(note).not.toContainText(code);
      await expect(note).not.toContainText("raw server text");
    });
  }

  test("restore button explains why it is disabled at 30 local flows", async ({ page }) => {
    await mockCloud(page, { drafts: [cloudRow("cloud-only", "سحابي")] });
    await page.addInitScript(([k, lib]) => localStorage.setItem(k as string, JSON.stringify(lib)), [LIB, seedLibrary(30)]);
    await page.goto("/milanochat/#/flows");
    const dialog = await openPanel(page);
    const restore = dialog.getByRole("button", { name: "استرجاع كنسخة غير مفعّلة" });
    await expect(restore).toBeDisabled();
    await expect(restore).toHaveAttribute("title", /30/);
    await expect(restore).toHaveAttribute("title", /الحد الأقصى/);
  });

  test("restore button has no limit tooltip below 30 flows", async ({ page }) => {
    await mockCloud(page, { drafts: [cloudRow("cloud-only", "سحابي")] });
    await page.goto("/milanochat/#/flows");
    const dialog = await openPanel(page);
    const restore = dialog.getByRole("button", { name: "استرجاع كنسخة غير مفعّلة" });
    await expect(restore).toBeEnabled();
    await expect(restore).not.toHaveAttribute("title", /.+/);
  });

  test("a loaded cloud draft that differs from the open flow arms the leave warning", async ({ page }) => {
    await mockCloud(page, { drafts: [cloudRow("default", "نسخة سحابية مختلفة")] });
    await page.goto("/milanochat/#/flows");
    expect(await fireBeforeUnload(page)).toBe(false); // nothing loaded yet
    const dialog = await openPanel(page);
    await expect(dialog.getByText("مختلف عن المحلي")).toBeVisible();
    expect(await fireBeforeUnload(page)).toBe(true);
    await dialog.getByRole("button", { name: "إغلاق المسودات السحابية" }).click();
    await expect.poll(() => fireBeforeUnload(page)).toBe(false); // panel closed: divergence no longer tracked
  });
});
