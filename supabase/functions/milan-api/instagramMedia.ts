/**
 * SERVER ONLY. Dashboard "post picker" read contract (milan-api action
 * "instagram_media"): the connected Instagram account's recent media, so the
 * owner can pick a post for a comment flow instead of typing its id.
 *
 * Request body: { tenantId?, limit?: 1..25 (default 12), accountId?: uuid }
 *   - the tenant is derived by the caller (JWT -> tenants.user_id, same as
 *     comment_activity); a posted tenant/account id is never trusted: the
 *     channel_accounts row is always read with tenant_id = derived tenant.
 *   - accountId omitted: the tenant's single non-disconnected Instagram account;
 *     2+ such accounts -> 409 account_ambiguous (the caller must say which).
 * Response 200: { ok:true, items:[{ id, caption, mediaType, permalink,
 *   thumbnailUrl, timestamp }] }   (id = Graph media id, digits only)
 * Errors: { ok:false, error, message(Arabic, safe) } with
 *   400 invalid_limit | invalid_account, 404 no_account,
 *   409 needs_reauth | account_ambiguous, 429 rate_limited,
 *   502 graph_error, 503 unavailable.
 *
 * Token: decrypted server-side (strict), sent ONLY in the Authorization
 * header, never returned, never logged. Nothing here logs captions, URLs or
 * provider bodies; callers see fixed Arabic messages.
 *
 * Instagram Login token ("IG...") -> graph.instagram.com/v21.0/me/media
 * (scope instagram_business_basic, already requested by the channels
 * function). Facebook Login token -> graph.facebook.com/v21.0/{ig id}/media.
 */
type Rec = Record<string, unknown>;
const rec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

export const MEDIA_LIMIT_MAX = 25;
export const MEDIA_LIMIT_DEFAULT = 12;
export const CAPTION_MAX = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Same shape commentTrigger.ts stores for Instagram (media.id, digits). */
const MEDIA_ID = /^[0-9]{1,32}$/;
const MEDIA_FIELDS = "id,caption,media_type,permalink,thumbnail_url,media_url,timestamp";

export type MediaItem = {
  id: string;
  caption: string;
  mediaType: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  timestamp: string | null;
};
export type MediaError =
  | "invalid_limit" | "invalid_account" | "no_account" | "needs_reauth"
  | "account_ambiguous" | "rate_limited" | "graph_error" | "unavailable";
export type MediaResult =
  | { ok: true; items: MediaItem[] }
  | { ok: false; error: MediaError; message: string; status: 400 | 404 | 409 | 429 | 502 | 503 };

const FAIL: Record<MediaError, { message: string; status: 400 | 404 | 409 | 429 | 502 | 503 }> = {
  invalid_limit: { message: "عدد المنشورات غير صالح", status: 400 },
  invalid_account: { message: "الحساب غير صالح", status: 400 },
  no_account: { message: "لا يوجد حساب إنستغرام مربوط", status: 404 },
  needs_reauth: { message: "انتهت صلاحية ربط إنستغرام — أعد ربط الحساب ثم حاول مرة أخرى", status: 409 },
  account_ambiguous: { message: "يوجد أكثر من حساب إنستغرام — حدّد الحساب", status: 409 },
  rate_limited: { message: "طلبات كثيرة إلى إنستغرام — حاول بعد قليل", status: 429 },
  graph_error: { message: "تعذر جلب المنشورات من إنستغرام — أدخل معرّف المنشور يدويًا", status: 502 },
  unavailable: { message: "الخدمة غير متاحة الآن — حاول مرة أخرى", status: 503 },
};
const fail = (error: MediaError): MediaResult => ({ ok: false, error, ...FAIL[error] });

export type MediaDeps = {
  /** Supabase-like client: only .from(...).select().eq()... is used. */
  db: { from: (t: string) => any };
  /** Strict token decrypt: THROWS on any failure or empty token. */
  decryptToken: (stored: string) => Promise<string>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
};

const httpsUrl = (v: unknown, host: RegExp): string | null => {
  if (typeof v !== "string" || v.length === 0 || v.length > 2000) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && host.test(u.hostname) ? u.href : null;
  } catch { return null; }
};
/** Instagram / Facebook CDN or instagram.com hosts only. */
const MEDIA_HOST = /(^|\.)(instagram\.com|cdninstagram\.com|fbcdn\.net)$/i;
const PERMALINK_HOST = /(^|\.)instagram\.com$/i;

/** Pure: Graph `data[]` -> safe items (invalid ids dropped, bounded). */
export function mapMedia(data: unknown, limit: number): MediaItem[] {
  if (!Array.isArray(data)) return [];
  const out: MediaItem[] = [];
  for (const m of data) {
    if (out.length >= limit) break;
    if (!rec(m) || typeof m.id !== "string" || !MEDIA_ID.test(m.id)) continue;
    const caption = typeof m.caption === "string"
      ? m.caption.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, CAPTION_MAX) : "";
    const ts = typeof m.timestamp === "string" && m.timestamp.length <= 40 && !Number.isNaN(Date.parse(m.timestamp))
      ? m.timestamp : null;
    out.push({
      id: m.id,
      caption,
      mediaType: typeof m.media_type === "string" && /^[A-Z_]{1,32}$/.test(m.media_type) ? m.media_type : "UNKNOWN",
      permalink: httpsUrl(m.permalink, PERMALINK_HOST),
      thumbnailUrl: httpsUrl(m.thumbnail_url, MEDIA_HOST) ?? httpsUrl(m.media_url, MEDIA_HOST),
      timestamp: ts,
    });
  }
  return out;
}

/** Graph failure -> safe error code (status / numeric code only; no body text). */
export function graphErrorCode(status: number, code: unknown): MediaError {
  if (status === 401 || status === 403 || code === 190 || code === 102 || code === 10 || code === 200) return "needs_reauth";
  if (status === 429 || code === 4 || code === 17 || code === 32 || code === 613) return "rate_limited";
  return "graph_error";
}

export async function listInstagramMedia(
  deps: MediaDeps, tenantId: string, input: { limit?: unknown; accountId?: unknown },
): Promise<MediaResult> {
  if (typeof tenantId !== "string" || !UUID.test(tenantId)) return fail("unavailable");
  const limit = input.limit === undefined || input.limit === null ? MEDIA_LIMIT_DEFAULT : input.limit;
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > MEDIA_LIMIT_MAX) {
    return fail("invalid_limit");
  }
  const wanted = input.accountId === undefined || input.accountId === null || input.accountId === "" ? null : input.accountId;
  if (wanted !== null && (typeof wanted !== "string" || !UUID.test(wanted))) return fail("invalid_account");

  let rows: Rec[];
  try {
    let q = deps.db.from("channel_accounts")
      .select("id,external_id,status,access_token_encrypted")
      .eq("tenant_id", tenantId).eq("platform", "instagram")
      .or("status.is.null,status.neq.disconnected");
    if (wanted) q = q.eq("id", wanted);
    const { data, error } = await q.limit(2);
    if (error || !Array.isArray(data)) return fail("unavailable");
    rows = (data as unknown[]).filter(rec);
  } catch { return fail("unavailable"); }
  // Defense in depth: never use a row that is not of this tenant.
  rows = rows.filter((r) => r.tenant_id === undefined || r.tenant_id === tenantId);
  if (rows.length === 0) return fail("no_account");
  if (rows.length > 1) return fail("account_ambiguous");
  const a = rows[0];
  if (a.status !== undefined && a.status !== null && a.status !== "active") return fail("needs_reauth");
  const externalId = String(a.external_id ?? "");
  if (typeof a.access_token_encrypted !== "string" || !a.access_token_encrypted) return fail("needs_reauth");

  let token: string;
  try { token = await deps.decryptToken(a.access_token_encrypted); } catch { return fail("needs_reauth"); }

  const qs = `fields=${MEDIA_FIELDS}&limit=${limit}`;
  let url: string;
  if (token.startsWith("IG")) url = `https://graph.instagram.com/v21.0/me/media?${qs}`;
  else if (/^[0-9]{1,32}$/.test(externalId)) url = `https://graph.facebook.com/v21.0/${externalId}/media?${qs}`;
  else return fail("unavailable");

  let res: Response;
  try {
    res = await deps.fetch(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 8000),
    });
  } catch {
    console.warn("[instagram_media] network_error");
    return fail("graph_error");
  }
  let body: unknown = null;
  try { body = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    const c = rec(body) && rec(body.error) ? body.error.code : undefined;
    const code = graphErrorCode(res.status, typeof c === "number" ? c : undefined);
    console.warn("[instagram_media] graph_http_error", { status: res.status, code });
    return fail(code);
  }
  if (!rec(body) || !Array.isArray(body.data)) return fail("graph_error");
  return { ok: true, items: mapMedia(body.data, limit) };
}
