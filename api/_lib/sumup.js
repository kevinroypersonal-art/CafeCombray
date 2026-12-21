"use strict";
// Client SumUp en lecture seule (clé API secrète du commerce, SUMUP_API_KEY, « sup_sk_… ») : réessais sur 429 / 5xx,
// User-Agent obligatoire. L'API « sales » (détail des produits) n'est pas documentée publiquement : sa forme a été
// relevée sur le vrai compte le 14/12/2026 (montants entiers en unités mineures selon currency.scale, totaux TTC et HT
// par ligne après remises, 10 ventes par page de la plus récente à la plus ancienne, page suivante par
// « pagination_token ») ; normalizeSale garde une lecture tolérante de l'ancienne forme supposée.
const UA = "CafeCombray-Admin/1.0";

class SumUpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function configured() { return !!process.env.SUMUP_API_KEY || !!globalThis.__sumupFetch; }

async function get(path, query) {
  const doFetch = globalThis.__sumupFetch || fetch; // le serveur local et les tests branchent un faux SumUp
  const url = "https://api.sumup.com" + path + (query ? "?" + query : "");
  for (let attempt = 0; ; attempt++) {
    const res = await doFetch(url, { redirect: "error", signal: AbortSignal.timeout(15000), headers: { Authorization: "Bearer " + (process.env.SUMUP_API_KEY || "demo"), Accept: "application/json", "User-Agent": UA } });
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

/** Une page de ventes (10, de la plus récente à la plus ancienne) ; `next` = curseur de la page suivante. */
async function salesPage(code, cursor) {
  const body = await get("/v1.0/merchants/" + encodeURIComponent(code) + "/sales", cursor || "");
  const items = Array.isArray(body) ? body : body.items || body.sales || body.data || [];
  const href = (body.links || []).find?.(l => l.rel === "next")?.href;
  const token = body.pagination_token || body.next_page_token || body.next_cursor;
  const param = body.pagination_token ? "pagination_token" : "page_token";
  return { sales: items.map(normalizeSale).filter(Boolean), next: items.length ? (href ? nextQuery(href) : token ? param + "=" + encodeURIComponent(token) : null) : null };
}

function normalizeSale(s) {
  const ts = time(s.created_at) ?? time(s.timestamp) ?? time(s.date);
  if (ts == null) return null;
  const status = (str(s.state) || str(s.status) || "").toUpperCase();
  // Seules les ventes finalisées comptent (observé : CLOSED) ; une vente ouverte ou annulée n'est pas une vente.
  if (/CANCEL|FAIL|VOID|DELETE|OPEN|PENDING|DRAFT/.test(status)) return null;
  const minor = 10 ** num(obj(s.currency)?.scale ?? 2);
  const raw = s.products || s.items || s.line_items || [];
  const items = (Array.isArray(raw) ? raw : []).map(it => {
    const qty = num(it.quantity ?? it.qty ?? 1) || 1;
    const price = obj(it.price);
    if (price) {
      // Forme réelle : totaux de la ligne en unités mineures, remises déduites (_final).
      // unit_amount : prix catalogue sans suppléments (modifiers) ni remises, pour comparer à la carte.
      const gross = num(price.total_gross_amount_final ?? price.total_gross_amount) / minor;
      const net = num(price.total_net_amount_final ?? price.total_net_amount) / minor;
      const tax = (price.taxes_final || price.taxes || [])[0];
      const custom = str(it.type) === "CUSTOM";
      // « | » sépare les catégories dans les combinaisons stockées par vente (sales-model.js, addSale).
      const cat = ((it.categories || []).map(c => str(c?.name)).find(Boolean) || "").replace(/\|/g, "/").trim() || (custom ? "Montant libre" : null);
      return {
        name: (str(it.name) || "").trim() || (custom ? "Montant libre" : ""), qty, cat, custom,
        ttc: Math.round(gross * 100) / 100, ht: Math.round(net * 100) / 100,
        base: price.unit_amount != null ? Math.round(num(price.unit_amount) / minor * qty * 100) / 100 : null,
        vat: tax && tax.percentage != null ? num(tax.percentage) / 100000 : null,
      };
    }
    const unit = num(it.price_with_vat ?? it.price ?? it.unit_price);
    const total = num(it.total_with_vat ?? it.total_price ?? it.total ?? it.amount) || unit * qty;
    let vat = it.vat_rate ?? it.vat ?? obj(it.tax)?.rate;
    vat = vat == null ? null : num(vat) > 1 ? num(vat) / 100 : num(vat);
    return { name: (str(it.name) || str(it.title) || "").trim(), qty, ttc: Math.round(total * 100) / 100, vat };
  });
  return { ts, items };
}

async function payouts(code, start, end) {
  const query = new URLSearchParams({ start_date: start, end_date: end, limit: "9999", format: "json" });
  return get("/v1.0/merchants/" + encodeURIComponent(code) + "/payouts", query);
}

module.exports = { configured, merchantCode, payments, payouts, salesPage, normalizeSale, SumUpError };
