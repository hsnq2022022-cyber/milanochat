import { useCallback, useEffect, useState } from "react";

const btn = "inline-flex items-center justify-center gap-2 min-h-[44px] px-4 rounded-xl border border-verde/30 text-verde font-bold text-sm hover:border-oro/60 hover:text-oro transition-colors disabled:opacity-50";

type State = { kind: "loading" | "off" | "error" } | { kind: "ready"; connected: boolean; status: string; email: string | null };

/* الرموز تبقى على الخادم فقط؛ الواجهة ترى حالة الربط والبريد. */
export default function GoogleConnectionPanel({ token, tenantId }: { token: string; tenantId: string }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const call = useCallback(async (action: "status" | "start" | "disconnect") => {
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL ?? ""}/functions/v1/google-workspace`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, apikey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? "", "content-type": "application/json" },
      body: JSON.stringify({ action, tenantId }),
    });
    return { code: res.status, data: await res.json().catch(() => ({})) };
  }, [token, tenantId]);

  const load = useCallback(async () => {
    try {
      const { code, data } = await call("status");
      if (code === 404 || code === 423) setState({ kind: "off" });
      else if (code !== 200) setState({ kind: "error" });
      else setState({ kind: "ready", connected: !!data.connected, status: data.status, email: data.email ?? null });
    } catch { setState({ kind: "off" }); }
  }, [call]);
  useEffect(() => { void load(); }, [load]);

  const connect = async () => {
    setBusy(true); setMsg(null);
    try {
      const { code, data } = await call("start");
      if (code !== 200 || typeof data.url !== "string" || !data.url.startsWith("https://accounts.google.com/")) throw new Error("start");
      window.location.assign(data.url);
    } catch { setMsg("تعذر بدء الربط. حاول مرة أخرى."); setBusy(false); }
  };
  const disconnect = async () => {
    if (!window.confirm("سيُلغى ربط حساب Google. متابعة؟")) return;
    setBusy(true); setMsg(null);
    try {
      if ((await call("disconnect")).code !== 200) throw new Error("disconnect");
      await load();
    } catch { setMsg("تعذر إلغاء الربط. حاول مرة أخرى."); } finally { setBusy(false); }
  };

  if (state.kind === "loading") return <p role="status" className="text-sm text-sage py-3">جارٍ التحميل…</p>;
  if (state.kind === "off") return <p className="text-sm text-sage py-3">هذه الميزة غير مفعّلة حاليًا.</p>;
  if (state.kind !== "ready") return <p role="alert" className="text-sm text-oro py-3">تعذر تحميل حالة الربط.</p>;

  return (
    <div data-testid="google-connection-panel" className="text-sm text-sage space-y-3">
      <p>{state.connected ? <>مربوط: <b dir="ltr">{state.email ?? "Google"}</b></> : state.status === "revoked" ? "انتهت صلاحية الربط. أعد ربط الحساب." : "لا يوجد حساب Google مربوط."}</p>
      <div className="flex flex-wrap gap-2">
        {!state.connected && <button type="button" onClick={connect} disabled={busy} className={btn}>ربط حساب Google</button>}
        {state.status !== "none" && <button type="button" onClick={disconnect} disabled={busy} className={btn}>إلغاء الربط</button>}
      </div>
      {msg && <p role="alert" className="text-oro">{msg}</p>}
    </div>
  );
}
