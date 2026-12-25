import { test, expect, type Page } from "@playwright/test";

/** Needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host); the session is seeded in localStorage. */
const URL_ = process.env.VITE_SUPABASE_URL ?? "";
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const FAKE_JWT = `${b64({ alg: "none" })}.${b64({ sub: "u1", exp: 4102444800, role: "authenticated" })}.sig`;

test.skip(!URL_.startsWith("http://mock."), "needs VITE_SUPABASE_URL=http://mock.supabase.test (fake host)");

const state = { active: false, calls: [] as string[] };

async function setup(page: Page) {
  state.active = false; state.calls = [];
  const ref = new URL(URL_).hostname.split(".")[0];
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    `sb-${ref}-auth-token`,
    JSON.stringify({
      access_token: FAKE_JWT, refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800,
      user: { id: "u1", aud: "authenticated", role: "authenticated", email: "t@example.test", app_metadata: {}, user_metadata: {}, created_at: "2024-01-01T00:00:00Z" },
    }),
  ]);
  await page.route(`${URL_}/**`, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(body) });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } });
    if (u.pathname.endsWith("/milan-api")) {
      const action = u.searchParams.get("action");
      if (action === "summary") return json({ tenant: { id: "11111111-1111-4111-8111-111111111111", businessName: "متجر تجريبي", isActive: true, creditsRemaining: 10, phone: "" }, wa: { status: "none" }, openUnresolved: 0 });
      return json(action === "agent_prompt" ? { prompt: null } : []);
    }
    if (u.pathname.endsWith("/rest/v1/rpc/mcp_link_status")) return json(state.active ? { active: true, created_at: "2026-12-25T10:00:00Z", expires_at: "2027-03-25T10:00:00Z", last_used_at: null } : { active: false });
    if (u.pathname.endsWith("/rest/v1/rpc/mcp_link_create")) { state.active = true; state.calls.push("create"); return json({ token: "milan_mcp_" + "ab".repeat(32), expires_at: "2027-03-25T10:00:00Z" }); }
    if (u.pathname.endsWith("/rest/v1/rpc/mcp_link_revoke")) { state.active = false; state.calls.push("revoke"); return json(null); }
    return json({});
  });
}


test("settings MCP section: create shows the link once, revoke asks first", async ({ page }) => {
  await setup(page);
  await page.goto("/milanochat/#/settings");
  await expect(page.getByTestId("settings-section-mcp").getByRole("heading", { level: 2 })).toContainText("MCP");
  await expect(page.getByTestId("mcp-link-panel")).toHaveCount(0);
  await page.getByTestId("settings-section-mcp-toggle").click();
  await expect(page.getByTestId("mcp-link-inactive")).toBeVisible();
  await expect(page.getByTestId("mcp-link-revoke")).toHaveCount(0);
  await page.getByTestId("mcp-link-create").click();
  const url = await page.getByTestId("mcp-link-url").inputValue();
  expect(url).toBe(`${URL_}/functions/v1/mcp/milan_mcp_${"ab".repeat(32)}`);
  await expect(page.getByTestId("mcp-link-active")).toBeVisible();
  page.once("dialog", (d) => d.dismiss());
  await page.getByTestId("mcp-link-revoke").click();
  await expect(page.getByTestId("mcp-link-active")).toBeVisible();
  expect(state.calls).toEqual(["create"]);
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("mcp-link-revoke").click();
  await expect(page.getByTestId("mcp-link-inactive")).toBeVisible();
  await expect(page.getByTestId("mcp-link-url")).toHaveCount(0);
  expect(state.calls).toEqual(["create", "revoke"]);
});
