import { useCallback, useEffect, useRef, useState } from "react";
import { Facebook, Instagram } from "lucide-react";
import { api, type CommentActivityItem } from "../lib/api";

/** تبويب «التعليقات» داخل الوارد: يُجلب عند الفتح وبالتحديث اليدوي فقط (بلا polling). */

const PAGE = 20;

const card = "bg-pine/50 border border-verde/12 rounded-xl";

const PLATFORM: Record<CommentActivityItem["platform"], { Icon: typeof Instagram; label: string; cls: string }> = {
  instagram: { Icon: Instagram, label: "Instagram", cls: "text-oro bg-oro/10 border-oro/30" },
  facebook: { Icon: Facebook, label: "Facebook", cls: "text-sky-300 bg-sky-400/10 border-sky-400/30" },
};

/** اسم طويل رقمي فقط (معرّف) يُختصر ويُعرض بلون خافت. */
const isNumericId = (n: string) => /^\d{8,}$/.test(n);

function Row({ it }: { it: CommentActivityItem }) {
  const pf = PLATFORM[it.platform] ?? PLATFORM.instagram;
  const name = (it.customerName || "").trim();
  const numeric = isNumericId(name);
  return (
    <li className={`${card} p-4 flex items-start gap-3`} data-testid="comment-item">
      <span
        data-testid="comment-platform"
        data-platform={it.platform}
        role="img"
        aria-label={pf.label}
        className={`shrink-0 w-9 h-9 rounded-full border flex items-center justify-center ${pf.cls}`}
      >
        <pf.Icon className="w-[18px] h-[18px]" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p
          data-testid="comment-author"
          className={`text-sm font-bold truncate notranslate ${numeric ? "text-sage tabular-nums" : "text-bone"}`}
          dir={numeric ? "ltr" : undefined}
          title={name || undefined}
        >
          {name ? (numeric ? `…${name.slice(-6)}` : name) : "—"}
        </p>
        <p data-testid="comment-text" className="mt-1 text-base sm:text-lg text-bone leading-7 whitespace-pre-wrap break-words notranslate">{it.commentText}</p>
      </div>
    </li>
  );
}

export default function CommentActivity({ tenantId, token, demo }: {
  tenantId: string;
  token: string | null;
  demo: boolean;
  /** غير مستخدم بعد تبسيط البطاقة؛ يبقى للتوافق مع المستدعي. */
  formatTime?: (iso: string) => string;
}) {
  const [items, setItems] = useState<CommentActivityItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState(false);
  const seq = useRef(0);

  const message = (code: string) =>
    code === "unavailable" ? "ميزة الردود على التعليقات غير مفعّلة بعد لحسابك." : "تعذر تحميل التعليقات";

  const load = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true); setError(null); setMoreError(false);
    try {
      const r = await api.getCommentActivity(tenantId, token, PAGE);
      if (my !== seq.current) return;
      setItems(r.items ?? []); setCursor(r.nextCursor ?? null);
    } catch (e) {
      if (my !== seq.current) return;
      setItems([]); setCursor(null); setError(e instanceof Error ? e.message : "error");
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, [tenantId, token]);

  useEffect(() => {
    if (demo) { setLoading(false); return; }
    load();
    return () => { seq.current++; };
  }, [demo, load]);

  const loadMore = async () => {
    if (!cursor || more) return;
    const my = seq.current;
    setMore(true); setMoreError(false);
    try {
      const r = await api.getCommentActivity(tenantId, token, PAGE, cursor);
      if (my !== seq.current) return;
      setItems((cur) => [...cur, ...(r.items ?? []).filter((n) => !cur.some((c) => c.id === n.id))]);
      setCursor(r.nextCursor ?? null);
    } catch {
      if (my === seq.current) setMoreError(true);
    } finally {
      setMore(false);
    }
  };

  return (
    <section className="max-w-2xl pb-[calc(6rem+env(safe-area-inset-bottom))]" data-testid="comment-activity">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-lg font-display font-bold text-bone">نشاط التعليقات</h2>
        <button
          type="button"
          onClick={load}
          disabled={loading || demo}
          className="min-h-[44px] px-4 rounded-xl border border-verde/25 text-mist text-sm font-semibold hover:border-oro/60 hover:text-oro transition-colors duration-200 ease-out focus:outline-none focus:ring-2 focus:ring-verde disabled:opacity-50 disabled:cursor-not-allowed"
        >
          تحديث
        </button>
      </div>

      {loading ? (
        <ul className="space-y-2" aria-busy="true" data-testid="comments-skeleton">
          {Array.from({ length: 4 }).map((_, i) => (
            <li key={i} className={`${card} p-4 animate-pulse space-y-2`}>
              <div className="h-3 bg-sage/10 rounded w-1/3" />
              <div className="h-3 bg-sage/10 rounded w-full" />
              <div className="h-3 bg-sage/5 rounded w-2/3" />
            </li>
          ))}
        </ul>
      ) : error ? (
        <div className={`${card} p-4 text-center`} role="alert" data-testid="comments-error">
          <p className="text-sm text-red-300 leading-6 break-words">{message(error)}</p>
          {error !== "unavailable" && (
            <button type="button" onClick={load} className="mt-3 min-h-[44px] px-5 rounded-xl bg-verde text-ink font-bold text-sm focus:outline-none focus:ring-2 focus:ring-oro">
              إعادة المحاولة
            </button>
          )}
        </div>
      ) : items.length === 0 ? (
        <div className={`${card} px-5 py-10 text-center`} data-testid="comments-empty">
          <p className="text-sm text-sage">لا توجد تعليقات بعد</p>
        </div>
      ) : (
        <>
          <ul className="space-y-2">
            {items.map((it) => <Row key={it.id} it={it} />)}
          </ul>
          {moreError && <p className="text-xs text-red-300 text-center mt-3" role="alert">تعذر تحميل المزيد</p>}
          {cursor && (
            <button
              type="button"
              onClick={loadMore}
              disabled={more}
              className="mt-3 w-full min-h-[44px] rounded-xl border border-verde/25 text-mist text-sm font-semibold hover:border-oro/60 hover:text-oro transition-colors duration-200 ease-out focus:outline-none focus:ring-2 focus:ring-verde disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {more ? "جارٍ التحميل…" : "تحميل المزيد"}
            </button>
          )}
        </>
      )}
    </section>
  );
}
