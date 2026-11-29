import { test, expect, type Page } from "@playwright/test";
import { MOCK_HOST } from "./flowActivationMock";

/**
 * Operator provisioning page (#/admin/flow-provisioning): confirm flows and what is (not) sent.
 *   VITE_SUPABASE_URL=http://mock.supabase.test VITE_SUPABASE_ANON_KEY=fake-anon-key npx playwright test tests/flow-provisioning-ui.spec.ts
 * The fake flow-provisioning server returns server-derived state (state / issues / secretActions), exactly as the
 * real handler does; every request is recorded so the specs can prove what the UI sent.
 */
test.skip(!MOCK_HOST, "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");

const URL_ = process.env.VITE_SUPABASE_URL ?? "";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const JWT = `${b64({ alg: "none" })}.${b64({ sub: "op", exp: 4102444800, role: "authenticated" })}.sig`;
const T_OFF = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", T_ON = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", T_PART = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const T_NONE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", T_TWO = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", T_TEST = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const A_OFF = "11111111-1111-4111-8111-111111111111", A_ON = "22222222-2222-4222-8222-222222222222", A_PART = "33333333-3333-4333-8333-333333333333";
const A_TWO1 = "44444444-4444-4444-8444-444444444444", A_TWO2 = "55555555-5555-4555-8555-555555555555", A_TEST = "66666666-6666-4666-8666-666666666666";
const NAME_OFF = "متجر النور", NAME_ON = "Store Active", NAME_PART = "Store Partial", NAME_NONE = "Store Without Channel", NAME_TWO = "Store Two Accounts", NAME_TEST = "Store In Test Mode";
const TEST_SWITCH = { enabled: true, production_approved: false, test_only: true };

type Row = Record<string, any>;
const base = (id: string, name: string, extra: Row = {}): Row => ({
  tenant_id: id, business_name: name, is_active: true, switch: null, registry: [], connected_accounts: [],
  state: "disabled", issues: [], secretActions: [], ...extra,
});
const rows = (): Row[] => [
  base(T_OFF, NAME_OFF, { connected_accounts: [{ channel_account_id: A_OFF, platform: "instagram" }] }),
  base(T_ON, NAME_ON, { state: "enabled", switch: { enabled: true, production_approved: true, test_only: false },
    registry: [{ channel_account_id: A_ON, platform: "instagram" }], connected_accounts: [{ channel_account_id: A_ON, platform: "instagram" }] }),
  base(T_PART, NAME_PART, { state: "partial", issues: ["secret_missing"], switch: { enabled: true, production_approved: true, test_only: false },
    registry: [{ channel_account_id: A_PART, platform: "instagram" }], connected_accounts: [{ channel_account_id: A_PART, platform: "instagram" }],
    secretActions: [{ action: "add", channelAccountId: A_PART, platform: "instagram" }] }),
  base(T_NONE, NAME_NONE),
  base(T_TEST, NAME_TEST, { state: "test", switch: TEST_SWITCH, registry: [{ channel_account_id: A_TEST, platform: "instagram" }],
    connected_accounts: [{ channel_account_id: A_TEST, platform: "instagram" }] }),
  base(T_TWO, NAME_TWO, { connected_accounts: [{ channel_account_id: A_TWO1, platform: "instagram" }, { channel_account_id: A_TWO2, platform: "instagram" }] }),
];

type Server = { operator: boolean; rows: Row[]; secretReadable: boolean; calls: Array<Record<string, any>>;
  provisionReply?: { status: number; body: any }; deprovisionReply?: { status: number; body: any }; approveReply?: { status: number; body: any }; };
async function setup(page: Page, o: Partial<Server> = {}) {
  const s: Server = { operator: true, rows: rows(), secretReadable: true, calls: [], ...o };
  const ref = new URL(URL_).hostname.split(".")[0];
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [`sb-${ref}-auth-token`, JSON.stringify({
    access_token: JWT, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800,
    user: { id: "op", aud: "authenticated", role: "authenticated", email: "op@example.test", app_metadata: {}, user_metadata: {}, created_at: "2024-01-01T00:00:00Z" } })]);
  await page.route(`${URL_}/**`, async (route) => {
    const req = route.request(), cors = { "access-control-allow-origin": "*" };
    const reply = (status: number, b: unknown) => route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(b) });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    if (!new URL(req.url()).pathname.endsWith("/flow-provisioning")) return reply(200, {});
    const body = req.postDataJSON?.() ?? {};
    s.calls.push(body);
    switch (body.action) {
      case "operator_status": return reply(200, { ok: true, operator: s.operator });
      case "list_status": return s.operator ? reply(200, { ok: true, secretReadable: s.secretReadable, tenants: s.rows }) : reply(403, { ok: false, error: "Operator access required" });
      case "provision_tenant": {
        if (s.provisionReply) return reply(s.provisionReply.status, s.provisionReply.body);
        const row = s.rows.find((r) => r.tenant_id === body.tenantId)!;
        // Provisioning leaves the tenant in TEST MODE only (never production-approved).
        Object.assign(row, { state: "partial", issues: ["secret_missing"], switch: TEST_SWITCH,
          registry: [{ channel_account_id: body.channelAccountId, platform: body.platform }],
          secretActions: [{ action: "add", channelAccountId: body.channelAccountId, platform: body.platform }] });
        return reply(200, { ok: true, outcome: "applied", tenantId: body.tenantId, channelAccountId: body.channelAccountId, platform: body.platform,
          secretActions: [{ action: "add", channelAccountId: body.channelAccountId, platform: body.platform }] });
      }
      case "approve_production": {
        if (s.approveReply) return reply(s.approveReply.status, s.approveReply.body);
        const row = s.rows.find((r) => r.tenant_id === body.tenantId)!;
        Object.assign(row, { state: "enabled", issues: [], switch: { enabled: true, production_approved: true, test_only: false }, secretActions: [] });
        return reply(200, { ok: true, outcome: "applied", tenantId: body.tenantId, secretActions: [] });
      }
      case "deprovision_tenant": {
        if (s.deprovisionReply) return reply(s.deprovisionReply.status, s.deprovisionReply.body);
        const row = s.rows.find((r) => r.tenant_id === body.tenantId)!;
        const acc = row.registry[0];
        Object.assign(row, { state: "partial", issues: ["secret_stale"], switch: { enabled: false, production_approved: true, test_only: false },
          secretActions: acc ? [{ action: "remove", channelAccountId: acc.channel_account_id, platform: acc.platform }] : [] });
        return reply(200, { ok: true, outcome: "applied", tenantId: body.tenantId,
          secretActions: acc ? [{ action: "remove", channelAccountId: acc.channel_account_id, platform: acc.platform }] : [] });
      }
      default: return reply(400, { ok: false, error: "Unknown action" });
    }
  });
  await page.goto("/milanochat/#/admin/flow-provisioning");
  return s;
}
const mutations = (s: Server) => s.calls.filter((c) => ["provision_tenant", "approve_production", "deprovision_tenant"].includes(c.action));
const state = (page: Page, id: string) => page.getByTestId(`flow-prov-state-${id}`);

test("a non-operator sees only 'not authorised' and the page never asks for tenant data", async ({ page }) => {
  const s = await setup(page, { operator: false });
  await expect(page.getByTestId("flow-prov-denied")).toContainText("غير مصرح");
  await expect(page.getByTestId("flow-prov-page")).toHaveCount(0);
  // (StrictMode may run the status effect twice in dev; what matters is that nothing else is ever requested)
  expect(new Set(s.calls.map((c) => c.action))).toEqual(new Set(["operator_status"]));
});

test("operator list shows each tenant's state, its issues and exactly which secret ids to edit", async ({ page }) => {
  await setup(page);
  await expect(state(page, T_OFF)).toHaveAttribute("data-state", "disabled");
  await expect(state(page, T_ON)).toHaveAttribute("data-state", "enabled");
  await expect(state(page, T_PART)).toHaveAttribute("data-state", "partial");
  await expect(page.getByTestId(`flow-prov-row-${T_PART}`)).toContainText("غير موجود في السر");
  const todo = page.getByTestId("flow-prov-secret-actions");
  await expect(todo).toContainText(A_PART);
  await expect(todo).toContainText("أضِف");
  // button availability follows state
  await expect(page.getByTestId(`flow-prov-provision-${T_OFF}`)).toBeEnabled();
  await expect(page.getByTestId(`flow-prov-deprovision-${T_OFF}`)).toBeDisabled();
  await expect(page.getByTestId(`flow-prov-provision-${T_ON}`)).toBeDisabled();
  await expect(page.getByTestId(`flow-prov-deprovision-${T_ON}`)).toBeEnabled();
  await expect(page.getByTestId(`flow-prov-nochannel-${T_NONE}`)).toBeVisible();
  await expect(page.getByTestId(`flow-prov-provision-${T_NONE}`)).toBeDisabled();
});

test("two separate steps per tenant: test-mode state, and 'Approve for production' only where it applies", async ({ page }) => {
  await setup(page);
  await expect(state(page, T_TEST)).toHaveAttribute("data-state", "test");
  await expect(state(page, T_TEST)).toContainText("غير معتمد للإنتاج");
  // never provisioned -> nothing to approve yet; already provisioned in test mode -> provision is done, approve is open
  await expect(page.getByTestId(`flow-prov-approve-${T_OFF}`)).toBeDisabled();
  await expect(page.getByTestId(`flow-prov-provision-${T_TEST}`)).toBeDisabled();
  await expect(page.getByTestId(`flow-prov-approve-${T_TEST}`)).toBeEnabled();
  // already in production -> approving again is not offered
  await expect(page.getByTestId(`flow-prov-approve-${T_ON}`)).toBeDisabled();
  await expect(page.getByTestId(`flow-prov-approve-${T_NONE}`)).toBeDisabled();
});

test("an unreadable allowlist secret is called out", async ({ page }) => {
  await setup(page, { secretReadable: false });
  await expect(page.getByTestId("flow-prov-secret-warning")).toContainText("غير مضبوط");
});

test("provision: the confirm dialog names the tenant; cancel sends nothing; confirm sends exactly one request", async ({ page }) => {
  const s = await setup(page);
  await page.getByTestId(`flow-prov-provision-${T_OFF}`).click();
  const dialog = page.getByTestId("flow-prov-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("flow-prov-dialog-name")).toHaveText(NAME_OFF);
  await page.getByTestId("flow-prov-cancel").click();
  await expect(dialog).toHaveCount(0);
  expect(mutations(s)).toEqual([]);

  await page.getByTestId(`flow-prov-provision-${T_OFF}`).click();
  await page.getByTestId("flow-prov-confirm").dblclick();
  await expect(dialog).toHaveCount(0);
  expect(mutations(s)).toEqual([{ action: "provision_tenant", tenantId: T_OFF, channelAccountId: A_OFF, platform: "instagram" }]);
  await expect(page.getByTestId("flow-prov-message")).toContainText("تم التفعيل التجريبي");
  await expect(page.getByTestId("flow-prov-message")).toContainText("الاعتماد للإنتاج خطوة منفصلة");
  await expect(page.getByTestId("flow-prov-secret-actions")).toContainText(A_OFF);
  await expect(state(page, T_OFF)).toHaveAttribute("data-state", "partial");
  // provisioning alone NEVER approves production: no approve call, no approval field in the request, and the
  // approve step is now open for this tenant (test mode) but was not taken
  expect(s.calls.some((c) => c.action === "approve_production")).toBe(false);
  expect(JSON.stringify(mutations(s))).not.toMatch(/approv|test_only/i);
  await expect(page.getByTestId(`flow-prov-approve-${T_OFF}`)).toBeEnabled();
});

test("provision on a tenant with two channel accounts sends the one the operator picked", async ({ page }) => {
  const s = await setup(page);
  await page.getByTestId(`flow-prov-account-${T_TWO}`).selectOption(A_TWO2);
  await page.getByTestId(`flow-prov-provision-${T_TWO}`).click();
  await page.getByTestId("flow-prov-confirm").click();
  await expect(page.getByTestId("flow-prov-dialog")).toHaveCount(0);
  expect(mutations(s)).toEqual([{ action: "provision_tenant", tenantId: T_TWO, channelAccountId: A_TWO2, platform: "instagram" }]);
});

test("deprovision requires typing the exact tenant name; wrong text keeps the button disabled; cancel sends nothing", async ({ page }) => {
  const s = await setup(page);
  await page.getByTestId(`flow-prov-deprovision-${T_ON}`).click();
  const confirm = page.getByTestId("flow-prov-confirm"), input = page.getByTestId("flow-prov-name-input");
  await expect(confirm).toBeDisabled();
  await input.fill("Store");
  await expect(confirm).toBeDisabled();
  await input.fill(NAME_ON.toLowerCase());
  await expect(confirm).toBeDisabled();
  await page.getByTestId("flow-prov-cancel").click();
  expect(mutations(s)).toEqual([]);

  await page.getByTestId(`flow-prov-deprovision-${T_ON}`).click();
  await expect(page.getByTestId("flow-prov-name-input")).toHaveValue("");
  await page.getByTestId("flow-prov-name-input").fill(NAME_ON);
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(page.getByTestId("flow-prov-dialog")).toHaveCount(0);
  expect(mutations(s)).toEqual([{ action: "deprovision_tenant", tenantId: T_ON, confirmName: NAME_ON }]);
  await expect(page.getByTestId("flow-prov-message")).toContainText("تم الإيقاف");
  const todo = page.getByTestId("flow-prov-secret-actions");
  await expect(todo).toContainText(A_ON);
  await expect(todo).toContainText("احذف");
});

test("a rate-limited provision shows the wait and changes nothing", async ({ page }) => {
  const s = await setup(page, { provisionReply: { status: 429, body: { ok: false, code: "rate_limited", retryAfterSeconds: 42 } } });
  await page.getByTestId(`flow-prov-provision-${T_OFF}`).click();
  await page.getByTestId("flow-prov-confirm").click();
  await expect(page.getByTestId("flow-prov-message")).toContainText("42");
  await expect(page.getByTestId("flow-prov-dialog")).toHaveCount(0);
  await expect(state(page, T_OFF)).toHaveAttribute("data-state", "disabled");
  expect(mutations(s)).toHaveLength(1);
});

test("server refusals and failures are explained without internal details", async ({ page }) => {
  const s = await setup(page, { provisionReply: { status: 409, body: { ok: false, code: "no_connected_channel", error: "internal detail" } } });
  await page.getByTestId(`flow-prov-provision-${T_OFF}`).click();
  await page.getByTestId("flow-prov-confirm").click();
  await expect(page.getByTestId("flow-prov-message")).toContainText("لا يوجد حساب قناة متصل");
  await expect(page.getByTestId("flow-prov-message")).not.toContainText("internal detail");
  s.provisionReply = { status: 500, body: { ok: false, error: "Provisioning failed; nothing was changed" } };
  await page.getByTestId(`flow-prov-provision-${T_OFF}`).click();
  await page.getByTestId("flow-prov-confirm").click();
  await expect(page.getByTestId("flow-prov-message")).toContainText("لم يتغير شيء");
  await expect(state(page, T_OFF)).toHaveAttribute("data-state", "disabled");
});

test("approve for production: needs the exact tenant name; wrong text keeps it disabled; cancel sends nothing; confirm sends one request", async ({ page }) => {
  const s = await setup(page);
  await page.getByTestId(`flow-prov-approve-${T_TEST}`).click();
  const dialog = page.getByTestId("flow-prov-dialog");
  await expect(dialog).toContainText("الاعتماد للإنتاج");
  await expect(page.getByTestId("flow-prov-dialog-name")).toHaveText(NAME_TEST);
  const confirm = page.getByTestId("flow-prov-confirm"), input = page.getByTestId("flow-prov-name-input");
  await expect(confirm).toBeDisabled();
  await input.fill("Store In Test");
  await expect(confirm).toBeDisabled();
  await input.fill(NAME_TEST.toUpperCase());
  await expect(confirm).toBeDisabled();
  await page.getByTestId("flow-prov-cancel").click();
  expect(mutations(s)).toEqual([]);

  await page.getByTestId(`flow-prov-approve-${T_TEST}`).click();
  await expect(page.getByTestId("flow-prov-name-input")).toHaveValue("");
  await page.getByTestId("flow-prov-name-input").fill(NAME_TEST);
  await expect(confirm).toBeEnabled();
  await confirm.dblclick();
  await expect(dialog).toHaveCount(0);
  expect(mutations(s)).toEqual([{ action: "approve_production", tenantId: T_TEST, confirmName: NAME_TEST }]);
  await expect(page.getByTestId("flow-prov-message")).toContainText("تم الاعتماد للإنتاج");
  await expect(state(page, T_TEST)).toHaveAttribute("data-state", "enabled");
  await expect(page.getByTestId(`flow-prov-approve-${T_TEST}`)).toBeDisabled();
});

test("approve refusals are explained and change nothing (rate limit, not provisioned, server failure)", async ({ page }) => {
  const s = await setup(page, { approveReply: { status: 429, body: { ok: false, code: "rate_limited", retryAfterSeconds: 23 } } });
  const approve = async () => {
    await page.getByTestId(`flow-prov-approve-${T_TEST}`).click();
    await page.getByTestId("flow-prov-name-input").fill(NAME_TEST);
    await page.getByTestId("flow-prov-confirm").click();
    await expect(page.getByTestId("flow-prov-dialog")).toHaveCount(0);
  };
  await approve();
  await expect(page.getByTestId("flow-prov-message")).toContainText("23");
  s.approveReply = { status: 409, body: { ok: false, code: "not_provisioned", error: "internal detail" } };
  await approve();
  await expect(page.getByTestId("flow-prov-message")).toContainText("فعّل العميل تجريبيًا أولًا");
  await expect(page.getByTestId("flow-prov-message")).not.toContainText("internal detail");
  s.approveReply = { status: 500, body: { ok: false, error: "Approval failed; nothing was changed" } };
  await approve();
  await expect(page.getByTestId("flow-prov-message")).toContainText("لم يتغير شيء");
  await expect(state(page, T_TEST)).toHaveAttribute("data-state", "test");
  expect(mutations(s)).toHaveLength(3);
});
