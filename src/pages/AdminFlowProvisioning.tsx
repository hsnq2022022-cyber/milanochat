import { useCallback, useEffect, useState } from "react";
import { getSupabase } from "../lib/supabase";
import { FUNCTIONS_BASE } from "../lib/api";

/* تفعيل التدفقات المتقدمة للعملاء — للمشغّل فقط (ADR-010، مقترح).
   الصلاحية تُتحقق في الخادم (FLOW_OPERATOR_USER_IDS)؛ هذه الصفحة لا تكتب في قاعدة البيانات أبدًا،
   وكل تغيير هو طلب واحد إلى الدالة flow-provisioning يُسجَّل باسم المشغّل.
   التفعيل تجريبي فقط؛ الاعتماد للإنتاج خطوة منفصلة تتطلب كتابة اسم العميل. */
type Ref = { channel_account_id: string; platform: string };
type SecretAction = { action: "add" | "remove"; channelAccountId: string; platform: string };
type Row = {
  tenant_id: string; business_name: string; is_active: boolean;
  switch: { enabled: boolean; production_approved: boolean; test_only: boolean } | null;
  registry: Ref[]; connected_accounts: Ref[];
  state: "enabled" | "test" | "disabled" | "partial"; issues: string[]; secretActions: SecretAction[];
};
type Dialog = { kind: "provision" | "approve" | "deprovision"; row: Row; account?: Ref } | null;

const SECRET = "FLOW_DURABLE_CANARY_ACCOUNT_ID";
const STATE_TEXT = { enabled: "مفعّل للإنتاج", test: "تجريبي (غير معتمد للإنتاج)", disabled: "غير مفعّل", partial: "ناقص — يحتاج إجراء" } as const;
const ISSUE_TEXT: Record<string, string> = {
  switch_off: "مفتاح العميل مغلق", registry_missing: "الحساب غير مسجّل في السجل",
  secret_missing: `معرّف الحساب غير موجود في السر ${SECRET}`, secret_stale: `معرّف الحساب ما زال في السر ${SECRET}`,
  secret_unreadable: `السر ${SECRET} غير مضبوط أو غير صالح`,
};
const ERROR_TEXT: Record<string, string> = {
  tenant_not_found: "العميل غير موجود", tenant_inactive: "العميل غير مفعّل في المنصة",
  no_connected_channel: "لا يوجد حساب قناة متصل لهذا العميل", registry_conflict: "حساب آخر مسجّل لهذا العميل والمنصة",
  name_mismatch: "اسم العميل المكتوب لا يطابق", not_provisioned: "فعّل العميل تجريبيًا أولًا ثم اعتمده للإنتاج", invalid_arguments: "بيانات غير صالحة",
};
const env = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {});
const platformName = (p: string) => (p === "instagram" ? "Instagram" : p === "facebook" ? "Facebook" : p === "whatsapp" ? "WhatsApp" : p);
const shortId = (id: string) => id.slice(0, 8);
const provisioned = (r: Row) => r.switch?.enabled === true && r.registry.length > 0;
const inProduction = (r: Row) => r.switch?.enabled === true && r.switch.production_approved && !r.switch.test_only;

async function post<T>(token: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${FUNCTIONS_BASE}/flow-provisioning`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: env.VITE_SUPABASE_ANON_KEY ?? "", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error("request failed"), { status: res.status, data });
  return data as T;
}

export default function AdminFlowProvisioning() {
  const [token, setToken] = useState<string | null>(null);
  const [operator, setOperator] = useState<boolean | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [secretReadable, setSecretReadable] = useState(true);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<Dialog>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [todo, setTodo] = useState<SecretAction[]>([]);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const sb = getSupabase();
    if (!sb) { setOperator(false); return; }
    sb.auth.getSession().then(({ data }) => {
      const t = data.session?.access_token ?? null;
      setToken(t);
      if (!t) { setOperator(false); return; }
      post<{ operator: boolean }>(t, { action: "operator_status" }).then((r) => setOperator(r.operator === true)).catch(() => setOperator(false));
    });
  }, []);

  const load = useCallback(async () => {
    if (!token) return;
    setLoadError(false);
    try {
      const r = await post<{ tenants: Row[]; secretReadable: boolean }>(token, { action: "list_status" });
      setRows(r.tenants); setSecretReadable(r.secretReadable);
    } catch { setLoadError(true); }
  }, [token]);
  useEffect(() => { if (operator) void load(); }, [operator, load]);

  const accountFor = (row: Row): Ref | undefined =>
    row.connected_accounts.find((a) => a.channel_account_id === picked[row.tenant_id]) ?? row.connected_accounts[0];

  const closeDialog = () => { if (!busy) { setDialog(null); setTyped(""); } };
  const confirm = async () => {
    if (!token || !dialog || busy) return;
    const { kind, row, account } = dialog;
    if (kind !== "provision" && typed.trim() !== row.business_name.trim()) return;
    setBusy(true); setMsg(null);
    try {
      type Reply = { outcome: string; secretActions: SecretAction[] };
      // Provisioning sends NO approval field of any kind: production approval is only ever the separate action below.
      const r = kind === "provision" && account
        ? await post<Reply>(token, { action: "provision_tenant", tenantId: row.tenant_id, channelAccountId: account.channel_account_id, platform: account.platform })
        : kind === "approve"
          ? await post<Reply>(token, { action: "approve_production", tenantId: row.tenant_id, confirmName: typed })
          : await post<Reply>(token, { action: "deprovision_tenant", tenantId: row.tenant_id, confirmName: typed });
      setTodo(r.secretActions ?? []);
      setMsg({ ok: true, text: r.outcome === "noop" ? "لا تغيير: الحالة المطلوبة قائمة بالفعل"
        : kind === "provision" ? "تم التفعيل التجريبي وسُجّل باسمك؛ الاعتماد للإنتاج خطوة منفصلة"
        : kind === "approve" ? "تم الاعتماد للإنتاج وسُجّل باسمك" : "تم الإيقاف وسُجّل باسمك" });
      setDialog(null); setTyped("");
      await load();
    } catch (e) {
      const d = (e as { data?: { code?: string; retryAfterSeconds?: number } }).data ?? {};
      const text = d.code === "rate_limited" ? `مسموح بتفعيل واحد في الدقيقة؛ أعد المحاولة بعد ${d.retryAfterSeconds ?? 60} ثانية`
        : (d.code && ERROR_TEXT[d.code]) || "تعذر التنفيذ ولم يتغير شيء";
      setMsg({ ok: false, text }); setDialog(null); setTyped("");
    } finally { setBusy(false); }
  };

  const box = "bg-pine/70 border border-verde/15 rounded-2xl p-4 mb-3";
  const btn = "min-h-[44px] px-4 rounded-xl border border-verde/30 text-bone font-bold text-sm disabled:opacity-50";
  if (operator === null) return <div className="min-h-screen bg-night text-bone p-6" dir="rtl" role="status">جارٍ التحقق…</div>;
  if (!operator) return <div className="min-h-screen bg-night text-bone p-6" dir="rtl" data-testid="flow-prov-denied"><p role="alert">غير مصرح لك بهذه الصفحة.</p></div>;

  const pending = [...rows?.flatMap((r) => r.secretActions) ?? [], ...todo]
    .filter((a, i, all) => all.findIndex((b) => b.action === a.action && b.channelAccountId === a.channelAccountId) === i);

  return (
    <div className="min-h-screen bg-night text-bone font-body" dir="rtl">
      <main className="max-w-3xl mx-auto px-4 py-5" data-testid="flow-prov-page">
        <h1 className="font-display font-bold text-2xl mb-1">تفعيل التدفقات للعملاء</h1>
        <p className="text-sm text-sage mb-4">
          لكل عميل ثلاث طبقات: مفتاح العميل، وتسجيل الحساب، والسر <code dir="ltr">{SECRET}</code>. هذه الصفحة تضبط الأوليين في خطوة واحدة مسجّلة باسمك،
          وتخبرك بما يجب إضافته أو حذفه في السر (لا يمكن تعديله من الواجهة).
        </p>
        {!secretReadable && <p role="alert" className="text-sm text-oro mb-3" data-testid="flow-prov-secret-warning">السر {SECRET} غير مضبوط أو غير صالح؛ لن يُخدم أي حساب حتى يُضبط.</p>}
        {msg && <p role={msg.ok ? "status" : "alert"} data-testid="flow-prov-message" className={msg.ok ? "text-sm text-verde mb-3" : "text-sm text-oro mb-3"}>{msg.text}</p>}
        {pending.length > 0 && (
          <section className={box} data-testid="flow-prov-secret-actions" aria-label="إجراءات السر المطلوبة">
            <h2 className="font-bold text-sm mb-2">مطلوب منك تعديل السر <code dir="ltr">{SECRET}</code></h2>
            <ul className="text-sm space-y-1">
              {pending.map((a) => (
                <li key={a.action + a.channelAccountId}>
                  <b>{a.action === "add" ? "أضِف" : "احذف"}</b> <code dir="ltr">{a.channelAccountId}</code> ({platformName(a.platform)})
                </li>
              ))}
            </ul>
          </section>
        )}
        {loadError && <p role="alert" className="text-sm text-oro mb-3">تعذر تحميل الحالة. <button type="button" className="underline" onClick={() => void load()}>إعادة المحاولة</button></p>}
        {rows === null && !loadError && <p role="status" className="text-sm text-sage">جارٍ تحميل العملاء…</p>}
        {rows?.length === 0 && <p className="text-sm text-sage">لا يوجد عملاء.</p>}
        <ul data-testid="flow-prov-list">
          {rows?.map((row) => {
            const acc = accountFor(row);
            return (
              <li key={row.tenant_id} className={box} data-testid={`flow-prov-row-${row.tenant_id}`}>
                <div className="flex items-center justify-between gap-3 mb-2">
                  <b className="min-w-0 truncate">{row.business_name}</b>
                  <span data-testid={`flow-prov-state-${row.tenant_id}`} data-state={row.state}
                    className={row.state === "enabled" ? "text-verde text-sm" : row.state === "partial" ? "text-oro text-sm" : "text-sage text-sm"}>{STATE_TEXT[row.state]}</span>
                </div>
                {!row.is_active && <p className="text-xs text-oro mb-2">العميل غير مفعّل في المنصة</p>}
                {row.issues.length > 0 && <ul className="text-xs text-oro mb-2">{row.issues.map((i) => <li key={i}>{ISSUE_TEXT[i] ?? i}</li>)}</ul>}
                {row.connected_accounts.length === 0
                  ? <p className="text-xs text-sage mb-2" data-testid={`flow-prov-nochannel-${row.tenant_id}`}>لا يوجد حساب قناة متصل</p>
                  : row.connected_accounts.length > 1 && (
                    <label className="block text-xs mb-2">حساب القناة
                      <select data-testid={`flow-prov-account-${row.tenant_id}`} className="block w-full min-h-[44px] rounded-xl bg-night/60 border border-verde/20 px-3 text-bone"
                        value={acc?.channel_account_id ?? ""} onChange={(e) => setPicked((p) => ({ ...p, [row.tenant_id]: e.target.value }))}>
                        {row.connected_accounts.map((a) => <option key={a.channel_account_id} value={a.channel_account_id}>{platformName(a.platform)} · {shortId(a.channel_account_id)}</option>)}
                      </select>
                    </label>)}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btn} data-testid={`flow-prov-provision-${row.tenant_id}`} disabled={busy || !acc || !row.is_active || provisioned(row)}
                    onClick={() => acc && setDialog({ kind: "provision", row, account: acc })}>تفعيل تجريبي</button>
                  <button type="button" className={btn} data-testid={`flow-prov-approve-${row.tenant_id}`} disabled={busy || !provisioned(row) || inProduction(row)}
                    onClick={() => { setTyped(""); setDialog({ kind: "approve", row }); }}>اعتماد للإنتاج</button>
                  <button type="button" className={btn} data-testid={`flow-prov-deprovision-${row.tenant_id}`} disabled={busy || row.state === "disabled"}
                    onClick={() => { setTyped(""); setDialog({ kind: "deprovision", row }); }}>إيقاف</button>
                </div>
              </li>
            );
          })}
        </ul>
      </main>

      {dialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3" dir="rtl">
          <section role="dialog" aria-modal="true" aria-labelledby="flow-prov-dialog-title" data-testid="flow-prov-dialog"
            className="w-full max-w-md rounded-2xl border border-verde/30 bg-pine p-5 text-bone">
            <h2 id="flow-prov-dialog-title" className="font-bold mb-2">{dialog.kind === "provision" ? "تأكيد التفعيل التجريبي" : dialog.kind === "approve" ? "تأكيد الاعتماد للإنتاج" : "تأكيد الإيقاف"}</h2>
            {dialog.kind === "provision" && dialog.account ? (
              <p className="text-sm mb-4">
                سيُفعَّل التدفق المتقدم للعميل <b data-testid="flow-prov-dialog-name">{dialog.row.business_name}</b> على حساب {platformName(dialog.account.platform)} ({shortId(dialog.account.channel_account_id)}) في <b>الوضع التجريبي فقط</b>.
                لن يخدم عملاء حقيقيين حتى تعتمده للإنتاج بخطوة منفصلة، ويلزم أيضًا إضافة المعرّف إلى السر.
              </p>
            ) : (
              <>
                <p className="text-sm mb-2">{dialog.kind === "approve"
                  ? <>سيُعتمد العميل <b data-testid="flow-prov-dialog-name">{dialog.row.business_name}</b> للإنتاج: سيخدم التدفق ردودًا حقيقية لعملائه. اكتب اسم العميل للتأكيد:</>
                  : <>سيُغلق مفتاح العميل <b data-testid="flow-prov-dialog-name">{dialog.row.business_name}</b> ويبقى السجل للتدقيق. اكتب اسم العميل للتأكيد:</>}</p>
                <input data-testid="flow-prov-name-input" aria-label="اسم العميل للتأكيد" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl bg-night/60 border border-verde/20 px-3 text-bone mb-4" />
              </>
            )}
            <div className="flex gap-2">
              <button type="button" className={btn} data-testid="flow-prov-confirm" onClick={() => void confirm()}
                disabled={busy || (dialog.kind !== "provision" && typed.trim() !== dialog.row.business_name.trim())}>
                {dialog.kind === "provision" ? "تفعيل تجريبي" : dialog.kind === "approve" ? "اعتماد للإنتاج" : "إيقاف"}</button>
              <button type="button" className={btn} data-testid="flow-prov-cancel" onClick={closeDialog} disabled={busy}>إلغاء</button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
