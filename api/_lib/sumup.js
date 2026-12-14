"use strict";
// Client SumUp en lecture seule (clé API du commerce, SUMUP_API_KEY) : réessais sur 429 / 5xx, User-Agent obligatoire,
// et lecture tolérante des réponses (l'API « sales », qui donne le détail des produits, n'est pas documentée
// publiquement : tous les noms de champs supposés sont dans normalizeSale). Repris de Pilotage (sumupdash).
const UA = "CafeCombray-Admin/1.0";

class SumUpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function configured() { return !!process.env.SUMUP_API_KEY || !!globalThis.__sumupFetch; }

async function get(path, query) {
  const doFetch = globalThis.__sumupFetch || fetch; // le serveur local et les tests branchent un faux SumUp
  const url = "https://api.sumup.com" + path + (query ? "?" + query : "");
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(url, { headers: { Authorization: "Bearer " + (process.env.SUMUP_API_KEY || "demo"), Accept: "application/json", "User-Agent": UA } });
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const after = Number(res.headers.get("retry-after"));
      await new Promise(r => setTimeout(r, Math.min(after > 0 ? after * 1000 : 400 * 2 ** attempt, 10000)));
      continue;
    }
    const text = await res.text().catch(() => "");
    if (res.status === 401) throw new SumUpError(401, "SumUp refuse la clé API (SUMUP_API_KEY) : vérifiez-la ou créez-en une nouvelle.");
    if (res.status === 403) throw new SumUpError(403, "Cette clé SumUp n'a pas accès aux ventes : créez-la depuis le compte principal du commerce.");
    throw new SumUpError(res.status, "SumUp " + res.status + " sur " + path + " : " + text.slice(0, 160));
  }
}

const str = v => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);
const num = v => { const n = typeof v === "string" ? Number(v.replace(",", ".")) : typeof v === "number" ? v : NaN; return Number.isFinite(n) ? n : 0; };
const time = v => { const t = Date.parse(str(v) || ""); return Number.isFinite(t) ? t : null; };
const obj = v => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
const nextQuery = href => { const i = href.indexOf("?"); return i >= 0 ? href.slice(i + 1) : href.replace(/^\?/, ""); };

async function merchantCode() {
  if (process.env.SUMUP_MERCHANT_CODE) return process.env.SUMUP_MERCHANT_CODE;
  const me = await get("/v0.1/me");
  const code = str(obj(me.merchant_profile)?.merchant_code) || str(me.merchant_code);
  if (!code) throw new SumUpError(502, "SumUp n'a pas renvoyé de code commerçant.");
  return code;
}

/** Encaissements entre deux instants (ISO), page par page. */
async function payments(code, oldest, newest) {
  const out = [];
  let q = new URLSearchParams({ limit: "1000", order: "ascending", oldest_time: oldest, newest_time: newest });
  q.append("types[]", "PAYMENT");
  let query = q.toString();
  for (let page = 0; page < 200 && query; page++) {
    const body = await get("/v2.1/merchants/" + encodeURIComponent(code) + "/transactions/history", query);
    for (const t of body.items || []) {
      const ts = time(t.timestamp) ?? time(t.created_at);
      if (ts == null) continue;
      out.push({ ts, amount: num(t.amount), refunded: num(t.refunded_amount), status: (str(t.status) || "").toUpperCase(), type: (str(t.payment_type) || "AUTRE").toUpperCase() });
    }
    const href = (body.links || []).find(l => l.rel === "next")?.href;
    query = href ? nextQuery(href) : null;
  }
  return out;
}

/** Une page de ventes (25, de la plus récente à la plus ancienne) ; `next` = curseur de la page suivante. */
async function salesPage(code, cursor) {
  const body = await get("/v1.0/merchants/" + encodeURIComponent(code) + "/sales", cursor || "");
  const items = Array.isArray(body) ? body : body.items || body.sales || body.data || [];
  const href = (body.links || []).find?.(l => l.rel === "next")?.href;
  const token = body.next_page_token || body.next_cursor || body.cursor;
  return { sales: items.map(normalizeSale).filter(Boolean), next: items.length ? (href ? nextQuery(href) : token ? "page_token=" + encodeURIComponent(token) : null) : null };
}

function normalizeSale(s) {
  const ts = time(s.created_at) ?? time(s.timestamp) ?? time(s.date);
  if (ts == null) return null;
  const status = (str(s.status) || "").toUpperCase();
  if (/CANCEL|FAIL|VOID/.test(status)) return null;
  const raw = s.products || s.items || s.line_items || [];
  const items = (Array.isArray(raw) ? raw : []).map(it => {
    const qty = num(it.quantity ?? it.qty ?? 1) || 1;
    const unit = num(it.price_with_vat ?? it.price ?? it.unit_price);
    const total = num(it.total_with_vat ?? it.total_price ?? it.total ?? it.amount) || unit * qty;
    let vat = it.vat_rate ?? it.vat ?? obj(it.tax)?.rate;
    vat = vat == null ? null : num(vat) > 1 ? num(vat) / 100 : num(vat);
    return { name: (str(it.name) || str(it.title) || "").trim(), qty, ttc: Math.round(total * 100) / 100, vat };
  });
  return { ts, items };
}

module.exports = { configured, merchantCode, payments, salesPage, normalizeSale, SumUpError };
