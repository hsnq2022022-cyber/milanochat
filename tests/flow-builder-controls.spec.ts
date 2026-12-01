import { test, expect, type Page } from "@playwright/test";
import { moreAction, openMore } from "./flowHeader";

/**
 * F-4c: one spec per previously uncovered Builder control (docs/audits/F-4-builder-ui.md).
 * Local-only controls: no Supabase host needed. Panel controls live in flow-builder-panel-controls.spec.ts.
 */
const LIB = "social_flow_library_v1";
const SAVE = "social_flow_reactflow_v3";
const seedNode = (id: string, kind: string, y: number, extra: Record<string, unknown> = {}) =>
  ({ id, type: "flowNode", position: { x: 0, y }, data: { kind, title: kind, text: "", ...extra } });
const seedDoc = (name: string, extraNodes: unknown[] = []) => ({
  version: 3, name,
  nodes: [seedNode("s", "trigger", 0, { keywords: "hi", triggerMode: "keyword", platform: "instagram" }), seedNode("m", "message", 200, { text: "مرحبا" }), ...extraNodes],
  edges: [{ id: "e1", source: "s", target: "m", sourceHandle: "next", targetHandle: "in" }],
});
const seed = (page: Page, flows: Array<{ id: string; doc: unknown }>, activeFlowId = flows[0].id) =>
  page.addInitScript(([k, lib]) => localStorage.setItem(k as string, JSON.stringify(lib)), [LIB, { activeFlowId, flows }]);
const toast = (page: Page) => page.locator(".fs-toast");
const nodes = (page: Page) => page.locator(".react-flow__node");
/** The autosaved active document (autosave runs 700 ms after the last change). */
async function savedDoc(page: Page) {
  await page.waitForTimeout(950);
  return page.evaluate((k) => { const l = JSON.parse(localStorage.getItem(k)!); return l.flows.find((f: any) => f.id === l.activeFlowId).doc; }, LIB);
}
const flowCount = async (page: Page) => { await page.waitForTimeout(950); return page.evaluate((k) => JSON.parse(localStorage.getItem(k)!).flows.length, LIB); };
async function center(loc: ReturnType<Page["locator"]>) {
  const b = (await loc.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 6 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}
const addStepToolbar = (page: Page) => page.getByTitle("إضافة خطوة").first();
const paletteDialog = (page: Page) => page.getByRole("dialog", { name: "إضافة خطوة" });

test("back link navigates to the dashboard and points at #/dashboard", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  const back = page.getByRole("link", { name: "الرجوع إلى لوحة التحكم" });
  await expect(back).toHaveAttribute("href", "#/dashboard");
  await back.click();
  await expect(page).toHaveURL(/#\/dashboard/);
});

test("switcher footer 'New flow' creates a connected starter flow and switches to it", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await expect(nodes(page)).toHaveCount(6);
  await page.getByTestId("flow-switcher").click();
  await page.getByTestId("flow-switcher-list").getByRole("button", { name: "تدفق جديد" }).click();
  await expect(page.getByTestId("flow-switcher-list")).toHaveCount(0);
  await expect(nodes(page)).toHaveCount(2);
  await expect(toast(page)).toContainText("أُنشئ تدفق جديد");
  expect(await flowCount(page)).toBe(2);
});

test("switcher footer 'From scratch' creates a flow with only the start step", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await page.getByTestId("flow-switcher").click();
  await page.getByTestId("flow-switcher-list").getByRole("button", { name: "من الصفر" }).click();
  await expect(nodes(page)).toHaveCount(1);
  await expect(page.locator('.react-flow__node [data-kind="trigger"]')).toHaveCount(1);
  await expect(toast(page)).toContainText("تدفق فارغ");
});

test("delete flow is disabled with one flow; a dismissed confirm keeps it; an accepted confirm removes it", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  // Delete lives in the "⋯" menu (which closes after each action).
  const del = page.getByTestId("flow-more-list").getByRole("button", { name: "حذف التدفق الحالي" });
  await openMore(page);
  await expect(del).toBeDisabled();
  await page.keyboard.press("Escape");
  await moreAction(page, "إنشاء تدفق جديد");
  await openMore(page);
  await expect(del).toBeEnabled();
  expect(await flowCount(page)).toBe(2);
  let accept = false;
  const messages: string[] = [];
  page.on("dialog", (d) => { messages.push(d.message()); void (accept ? d.accept() : d.dismiss()); });
  await del.click();
  expect(messages.at(-1)).toContain("سيُحذف هذا التدفق المحلي");
  await expect(nodes(page)).toHaveCount(2); // dismissed: still on the new flow
  expect(await flowCount(page)).toBe(2);
  accept = true;
  await moreAction(page, "حذف التدفق الحالي");
  await expect(toast(page)).toContainText("حُذف التدفق المحلي");
  await expect(nodes(page)).toHaveCount(6); // back on the original flow
  expect(await flowCount(page)).toBe(1);
  await openMore(page);
  await expect(del).toBeDisabled();
});

test.describe("validation findings", () => {
  test.beforeEach(async ({ page }) => {
    await seed(page, [{ id: "f", doc: seedDoc("فحص", [seedNode("iso", "message", 400, { text: "معزولة" })]) }]);
    await page.goto("/milanochat/#/flows");
    await page.getByTitle("فحص التدفق").click();
  });

  test("clicking a finding closes the list and selects the offending step", async ({ page }) => {
    const row = page.locator(".fs-issue", { hasText: "غير قابلة للوصول" });
    await expect(row).toBeVisible();
    await expect(page.locator("aside")).toHaveCount(0);
    await row.click();
    await expect(page.locator(".fs-issues")).toHaveCount(0);
    await expect(page.locator("aside")).toBeVisible();
    await expect(page.locator("aside").getByRole("textbox", { name: "نص الرسالة" })).toHaveValue("معزولة");
  });

  test("the findings popover close button hides it without selecting anything", async ({ page }) => {
    await expect(page.locator(".fs-issues")).toBeVisible();
    await page.getByRole("button", { name: "إغلاق الفحص" }).click();
    await expect(page.locator(".fs-issues")).toHaveCount(0);
    await expect(page.locator("aside")).toHaveCount(0);
  });
});

test("export downloads social-flow-v3.json containing the open document", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  const [download] = await Promise.all([page.waitForEvent("download"), moreAction(page, "تصدير")]);
  expect(download.suggestedFilename()).toBe("social-flow-v3.json");
  const fs = await import("node:fs/promises");
  const doc = JSON.parse(await fs.readFile((await download.path())!, "utf8"));
  expect(doc.version).toBe(3);
  expect(doc.nodes).toHaveLength(6);
});

test("save writes the document and library to the browser and confirms", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await page.getByRole("textbox", { name: "اسم التدفق" }).fill("اسم محفوظ يدويًا");
  await moreAction(page, "حفظ");
  await expect(toast(page)).toContainText("حُفظت المسودة ومكتبة التدفقات في متصفحك");
  const stored = await page.evaluate(([a, b]) => ({ doc: JSON.parse(localStorage.getItem(a)!), lib: JSON.parse(localStorage.getItem(b)!) }), [SAVE, LIB]);
  expect(stored.doc.name).toBe("اسم محفوظ يدويًا");
  expect(stored.lib.flows.some((f: any) => f.doc.name === "اسم محفوظ يدويًا")).toBe(true);
});

test("add-step palette close button dismisses the palette", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await addStepToolbar(page).click();
  await expect(paletteDialog(page)).toBeVisible();
  await paletteDialog(page).getByRole("button", { name: "إغلاق قائمة الإضافة" }).click();
  await expect(paletteDialog(page)).toHaveCount(0);
});

test("a multi-output step asks which branch to extend before showing the palette", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  const question = page.locator('.react-flow__node:has([data-kind="question"])');
  await question.hover();
  await question.locator("button[aria-label^='إضافة خطوة بعد']").click();
  await expect(paletteDialog(page).getByText("اختر أي فرع")).toBeVisible();
  const branches = paletteDialog(page).locator(".space-y-1\\.5 button");
  await expect(branches).toHaveCount(3);
  await branches.first().click();
  await expect(paletteDialog(page).getByText("اختر أي فرع")).toHaveCount(0);
  await expect(paletteDialog(page).getByTestId("pal-kind-message")).toBeVisible();
  const before = await nodes(page).count();
  await paletteDialog(page).getByTestId("pal-kind-message").click();
  await expect(nodes(page)).toHaveCount(before + 1);
});

test("toast dismisses when clicked", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await moreAction(page, "نسخ التدفق");
  await expect(toast(page)).toBeVisible();
  await toast(page).click();
  await expect(toast(page)).toHaveCount(0);
});

test("minimap shows every step on desktop and panning it moves the viewport", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  const minimap = page.locator(".react-flow__minimap");
  await expect(minimap).toBeVisible();
  await expect(minimap.locator(".react-flow__minimap-node")).toHaveCount(6);
  const viewport = page.locator(".react-flow__viewport");
  const before = await viewport.getAttribute("style");
  const b = (await minimap.boundingBox())!;
  await drag(page, { x: b.x + b.width * 0.5, y: b.y + b.height * 0.5 }, { x: b.x + b.width * 0.9, y: b.y + b.height * 0.9 });
  await expect.poll(() => viewport.getAttribute("style")).not.toBe(before);
});

/* ---- canvas gestures (flow with one trigger + an unconnected step) ---- */
async function flowWithLooseStep(page: Page) {
  await page.goto("/milanochat/#/flows");
  await moreAction(page, "البدء من الصفر");
  await expect(nodes(page)).toHaveCount(1);
  await addStepToolbar(page).click();
  await paletteDialog(page).getByTestId("pal-kind-message").click();
  await expect(nodes(page)).toHaveCount(2);
}

test("dragging a step moves it and the move is undoable", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await page.waitForTimeout(1200); // initial auto-layout + fit-to-view have settled
  const node = nodes(page).nth(1);
  const id = (await node.getAttribute("data-id"))!;
  const pos = async () => (await savedDoc(page)).nodes.find((n: any) => n.id === id).position as { x: number; y: number };
  const start = await pos();
  const c = await center(node);
  await drag(page, c, { x: c.x + 120, y: c.y + 60 });
  const moved = await pos();
  expect(Math.abs(moved.x - start.x) + Math.abs(moved.y - start.y)).toBeGreaterThan(40);
  await page.getByTitle("تراجع Ctrl+Z").click();
  expect(await pos()).toEqual(start);
});

test("dragging from an output port to an input port creates a connection", async ({ page }) => {
  await flowWithLooseStep(page);
  expect((await savedDoc(page)).edges).toHaveLength(0);
  const out = page.locator('.react-flow__node:has([data-kind="trigger"]) .react-flow__handle.source').first();
  const input = page.locator('.react-flow__node:has([data-kind="message"]) .react-flow__handle.target').first();
  await drag(page, await center(out), await center(input));
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  const doc = await savedDoc(page);
  expect(doc.edges).toHaveLength(1);
  const kinds = Object.fromEntries(doc.nodes.map((n: any) => [n.id, n.data.kind]));
  expect([kinds[doc.edges[0].source], kinds[doc.edges[0].target]]).toEqual(["trigger", "message"]);
});

test("dropping a connection on empty canvas opens the palette for that output", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await moreAction(page, "البدء من الصفر");
  await expect(nodes(page)).toHaveCount(1);
  const out = page.locator(".react-flow__node .react-flow__handle.source").first();
  const from = await center(out);
  await drag(page, from, { x: from.x + 40, y: from.y + 320 });
  await expect(paletteDialog(page)).toBeVisible();
  await expect(paletteDialog(page).getByRole("heading")).toContainText("إضافة");
  const before = await nodes(page).count();
  await paletteDialog(page).getByTestId("pal-kind-message").click();
  await expect(nodes(page)).toHaveCount(before + 1);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
});

test("dragging an edge end onto another step reconnects it", async ({ page }) => {
  await page.goto("/milanochat/#/flows");
  await moreAction(page, "إنشاء تدفق جديد"); // trigger -> message, connected
  await expect(nodes(page)).toHaveCount(2);
  await addStepToolbar(page).click();
  await paletteDialog(page).getByTestId("pal-kind-message").click();
  await expect(nodes(page)).toHaveCount(3);
  const before = await savedDoc(page);
  const original = before.edges[0];
  const loose = before.nodes.find((n: any) => n.id !== original.source && n.id !== original.target);
  expect(loose).toBeTruthy();
  const updater = page.locator(".react-flow__edgeupdater-target").first();
  const target = page.locator(`.react-flow__node[data-id="${loose.id}"] .react-flow__handle.target`).first();
  await drag(page, await center(updater), await center(target));
  await expect.poll(async () => (await savedDoc(page)).edges[0]?.target).toBe(loose.id);
  expect((await savedDoc(page)).edges).toHaveLength(1);
});
