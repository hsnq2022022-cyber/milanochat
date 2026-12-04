import { test, expect, type Page } from "@playwright/test";
import { MOCK_HOST, mockActivation, operatorActionCalls, type ActivationServer } from "./flowActivationMock";
import { openMore } from "./flowHeader";

/**
 * Simple Flow Builder header at 390px (Arabic, RTL): ONE row with back, flow name
 * (+ channel badge), switcher, issues indicator, ONE "نشر" button and "⋯".
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-header-mobile.spec.ts
 * The badge specs need the fake host (the `accounts` reply decides "connected").
 */
const PHONE = { width: 390, height: 844 };
const customer = (o: Partial<ActivationServer> = {}): ActivationServer => ({ active: null, items: [], calls: [], ...o });

async function headerBoxes(page: Page) {
  const row = page.getByTestId("flow-header-row");
  return row.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const kids = [...el.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0 && b.height > 0);
    return { row: { top: r.top, bottom: r.bottom, width: r.width, height: r.height },
      kids: kids.map((b) => ({ top: b.top, bottom: b.bottom, left: b.left, right: b.right })) };
  });
}

test("390px: one header row, no horizontal overflow, Publish and ⋯ visible, old toolbars gone", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/milanochat/#/flows");
  const row = page.getByTestId("flow-header-row");
  await expect(row).toBeVisible();
  const { row: r, kids } = await headerBoxes(page);
  // Single row: every visible control sits inside the row's own band (no wrapping).
  expect(r.height).toBeLessThanOrEqual(64);
  for (const k of kids) {
    expect(k.top).toBeGreaterThanOrEqual(r.top - 1);
    expect(k.bottom).toBeLessThanOrEqual(r.bottom + 1);
    expect(k.left).toBeGreaterThanOrEqual(-1);
    expect(k.right).toBeLessThanOrEqual(PHONE.width + 1);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await expect(row.getByTestId("flow-publications")).toHaveText("نشر");
  await expect(row.getByRole("button", { name: "المزيد من الخيارات" })).toBeVisible();
  await expect(row.getByRole("textbox", { name: "اسم التدفق" })).toBeVisible();
  await expect(row.getByTestId("flow-issues")).toHaveAttribute("title", "فحص التدفق");
  await expect(row.getByRole("link", { name: "الرجوع إلى لوحة التحكم" })).toBeVisible();
  // Removed from the header: collapse toggle, saved-in-browser badge, chatbot note, second toolbar rows.
  await expect(page.getByRole("button", { name: /طي شريط أدوات التدفقات|إظهار شريط أدوات التدفقات/ })).toHaveCount(0);
  await expect(page.getByText("محفوظ في المتصفح")).toHaveCount(0);
  await expect(page.getByTestId("flow-chatbot-note")).toHaveCount(0);
  await expect(page.getByTestId("flow-toolbar-secondary")).toHaveCount(0);
  await expect(page.getByTestId("flow-save-warning")).toHaveCount(0);
  // AI assistant and Test are compact icon buttons with accessible labels (>= 44px targets).
  for (const name of ["مساعد الذكاء الاصطناعي", "تجربة"]) {
    const b = page.getByRole("button", { name, exact: true });
    await expect(b).toBeVisible();
    await expect(b).toHaveText("");
    const box = (await b.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

test("390px: ⋯ menu holds language, flow actions, files and cloud drafts; no advanced entry for a non-operator", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/milanochat/#/flows");
  const menu = await openMore(page);
  await expect(page.getByTestId("flow-more-menu")).toHaveAttribute("aria-expanded", "true");
  await expect(menu.getByTestId("flow-ui-language")).toHaveValue("ar");
  await expect(menu.getByRole("combobox", { name: "اختيار التدفق" })).toBeVisible();
  for (const name of ["إنشاء تدفق جديد", "البدء من الصفر", "نسخ التدفق", "حذف التدفق الحالي", "حفظ", "تصدير", "استيراد", "مسودات سحابية", "ترتيب تلقائي"])
    await expect(menu.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(menu.getByTestId("flow-advanced-versions")).toHaveCount(0);
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  // Outside tap closes it.
  await page.mouse.click(PHONE.width - 30, PHONE.height - 40); // empty canvas corner
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId("flow-more-menu")).toHaveAttribute("aria-expanded", "false");
});

test("autosave failure shows a small warning under the header only then", async ({ page }) => {
  // Phone widths open the step list by default; this test exercises the graph canvas, so it picks the graph view.
  await page.addInitScript(()=>{localStorage.setItem("flow_builder_view_v1","graph");});
  await page.setViewportSize(PHONE);
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === "social_flow_builder_v3" || key.startsWith("social_flow")) throw new DOMException("full", "QuotaExceededError");
      return original.call(this, key, value);
    };
  });
  await page.goto("/milanochat/#/flows");
  await page.locator(".react-flow__node").nth(1).click();
  await page.keyboard.press("Control+d");
  const warning = page.getByTestId("flow-save-warning");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("تعذّر الحفظ");
  await expect(page.getByTestId("flow-header")).toHaveAttribute("data-save-state", "failed");
});

test.describe("channel badge (fake host)", () => {
  test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");

  test("connected Instagram account: read-only badge, Publish opens the one-step panel with the chatbot note", async ({ page }) => {
    await page.setViewportSize(PHONE);
    const s = customer();
    await mockActivation(page, s);
    await page.goto("/milanochat/#/flows");
    const badge = page.getByTestId("flow-channel-badge");
    await expect(badge).toHaveAttribute("data-state", "connected");
    await expect(badge).toContainText("Instagram");
    expect(await badge.evaluate((el) => el.tagName)).toBe("SPAN"); // read-only, no picker
    await page.getByTestId("flow-publications").click();
    const dialog = page.getByRole("dialog", { name: "نشر التدفق" });
    await expect(dialog.getByTestId("flow-publish-account-name")).toHaveText("حساب القناة: Instagram");
    await expect(dialog.getByTestId("flow-publish-account")).toHaveCount(0);
    await expect(dialog.getByTestId("flow-chatbot-note")).toContainText("يستمر المساعد الذكي في الرد");
    await expect(dialog.getByTestId("flow-chatbot-note")).toHaveAttribute("title", /The AI chatbot keeps answering/);
    expect(operatorActionCalls(s.calls)).toEqual([]);
  });

  test("WhatsApp flow without a WhatsApp account: «غير متصل» links to the channels page; nothing picks the Instagram account", async ({ page }) => {
    // Phone widths open the step list by default; this test exercises the graph canvas, so it picks the graph view.
    await page.addInitScript(()=>{localStorage.setItem("flow_builder_view_v1","graph");});
    await page.setViewportSize(PHONE);
    const s = customer();
    await mockActivation(page, s);
    await page.goto("/milanochat/#/flows");
    await expect(page.getByTestId("flow-channel-badge")).toHaveAttribute("data-state", "connected");
    // Switch the trigger to WhatsApp (the only account is Instagram).
    await page.locator('.react-flow__node:has([data-kind="trigger"])').click();
    await page.getByTestId("step-settings-panel").getByRole("combobox", { name: "قناة بدء الأتمتة" }).selectOption("whatsapp");
    await page.keyboard.press("Escape");
    const badge = page.getByTestId("flow-channel-badge");
    await expect(badge).toHaveAttribute("data-state", "disconnected");
    await expect(badge).toHaveText("WhatsApp · غير متصل");
    await expect(badge).toHaveAttribute("href", "#/dashboard?tab=channels");
    // Capabilities are never asked for another platform's account after the switch.
    const before = s.calls.filter((c) => c.action === "capabilities").length;
    await page.getByTestId("flow-publications").click();
    const dialog = page.getByRole("dialog", { name: "نشر التدفق" });
    await expect(dialog.getByTestId("flow-publish-no-account")).toContainText("WhatsApp");
    await expect(dialog.getByTestId("flow-publish")).toBeDisabled();
    expect(s.calls.filter((c) => c.action === "capabilities").length).toBe(before);
    expect(s.calls.filter((c) => c.action === "publish_live")).toHaveLength(0);
  });
});
