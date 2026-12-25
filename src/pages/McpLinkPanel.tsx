import { useCallback, useEffect, useState } from "react";
import { Copy, Loader2 } from "lucide-react";
import { getSupabase } from "../lib/supabase";

/* رابط MCP السري: ربط الحساب بـ Claude أو ChatGPT أو Gemini أو أي أداة تدعم MCP.
   الرابط يُعرض مرة واحدة فقط عند إنشائه (يُحفظ في القاعدة بصمة SHA-256 فقط). */
type Status = { active: boolean; created_at?: string; expires_at?: string; last_used_at?: string | null };

export function mcpUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/functions/v1/mcp/${token}`;
}

const btn = "inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-verde/30 text-verde font-bold text-sm hover:border-oro/60 hover:text-oro transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-oro";
const fmt = (s?: string | null) => (s ? new Date(s).toLocaleDateString("ar-IQ") : "—");

export default function McpLinkPanel() {
  const [sb] = useState(() => getSupabase());
  const [status, setStatus] = useState<Status | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!sb) { setState("error"); return; }
    const { data, error } = await sb.rpc("mcp_link_status");
    if (error) { setState("error"); return; }
    setStatus(data as Status);
    setState("ready");
  }, [sb]);
  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    if (!sb) return;
    if (status?.active && !window.confirm("سيتوقف الرابط الحالي عن العمل فورًا ويحل محله رابط جديد. متابعة؟")) return;
    setBusy(true); setMsg(null); setCopied(false);
    try {
      const { data, error } = await sb.rpc("mcp_link_create");
      const token = (data as { token?: string } | null)?.token;
      if (error || !token) throw new Error("create");
      setUrl(mcpUrl(import.meta.env.VITE_SUPABASE_URL ?? "", token));
      await load();
    } catch { setMsg("تعذر إنشاء الرابط. حاول مرة أخرى."); } finally { setBusy(false); }
  };

  const revoke = async () => {
    if (!sb || !window.confirm("سيتوقف الرابط عن العمل فورًا وتفقد الأداة المربوطة وصولها. متابعة؟")) return;
    setBusy(true); setMsg(null);
    try {
      const { error } = await sb.rpc("mcp_link_revoke");
      if (error) throw new Error("revoke");
      setUrl(null);
      await load();
    } catch { setMsg("تعذر إلغاء الرابط. حاول مرة أخرى."); } finally { setBusy(false); }
  };

  const copy = async () => {
    if (!url) return;
    try { await navigator.clipboard.writeText(url); setCopied(true); } catch { setMsg("تعذر النسخ، انسخ الرابط يدويًا."); }
  };

  if (state === "loading") return <p role="status" className="flex items-center gap-2 text-sm text-sage py-3"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />جارٍ التحميل…</p>;
  if (state === "error") return <p role="alert" className="text-sm text-oro py-3">تعذر تحميل حالة الرابط. حاول مرة أخرى لاحقًا.</p>;

  return (
    <div data-testid="mcp-link-panel" className="text-sm text-sage space-y-3">
      <p>اربط حسابك بـ Claude أو ChatGPT أو Gemini أو أي أداة تدعم MCP لتسألها عن تدفقاتك وإحصائياتك، ولتنشئ وتعدّل <b className="text-bone">مسودات</b> تدفقات. لا تستطيع الأداة النشر أو التفعيل أو الحذف؛ أنت تراجع المسودة وتنشرها بنفسك.</p>

      {url && (
        <div data-testid="mcp-link-url-box" className="bg-night/50 border border-oro/40 rounded-xl p-3 space-y-2">
          <p className="text-oro font-bold">انسخ الرابط الآن، لن يظهر مرة أخرى.</p>
          <input readOnly dir="ltr" value={url} aria-label="رابط MCP السري" data-testid="mcp-link-url" onFocus={(e) => e.currentTarget.select()}
            className="w-full bg-night border border-verde/20 rounded-lg px-3 py-2 text-xs text-bone" />
          <button type="button" onClick={copy} className={btn}><Copy className="w-4 h-4" aria-hidden="true" />{copied ? "تم النسخ" : "نسخ الرابط"}</button>
        </div>
      )}

      {status?.active ? (
        <p data-testid="mcp-link-active">الرابط فعّال · أُنشئ {fmt(status.created_at)} · ينتهي {fmt(status.expires_at)} · آخر استخدام {fmt(status.last_used_at)}</p>
      ) : (
        <p data-testid="mcp-link-inactive">لا يوجد رابط فعّال.</p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={create} disabled={busy} data-testid="mcp-link-create" className={btn}>
          {status?.active ? "إنشاء رابط جديد" : "إنشاء رابط الربط"}
        </button>
        {status?.active && <button type="button" onClick={revoke} disabled={busy} data-testid="mcp-link-revoke" className={btn}>إلغاء الرابط</button>}
      </div>
      {msg && <p role="alert" className="text-oro">{msg}</p>}

      <div className="bg-night/50 border border-verde/12 rounded-xl p-3 space-y-2">
        <p className="font-bold text-bone">طريقة الربط</p>
        <p><b className="text-bone">Claude:</b> الإعدادات ← الموصلات ← إضافة موصل مخصص، والصق الرابط.</p>
        <p><b className="text-bone">ChatGPT:</b> الإعدادات ← التطبيقات والموصلات ← وضع المطور ← إنشاء موصل، والصق الرابط (يتطلب خطة مدفوعة).</p>
        <p><b className="text-bone">Gemini:</b> يدعم الاتصال بخوادم MCP في أدوات مثل Gemini CLI، وبعض الميزات غير متاحة لكل الدول.</p>
      </div>

      <p className="text-oro">الرابط سري كالكلمة: من يملكه يصل إلى بيانات حسابك المذكورة أعلاه حتى تلغيه أو تنتهي صلاحيته (90 يومًا). لا تشاركه علنًا، وإن تسرّب فأنشئ رابطًا جديدًا أو ألغِه.</p>
    </div>
  );
}
